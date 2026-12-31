#!/usr/bin/env python3
"""Verify release artifacts before they are staged or uploaded to GitHub.

Pure stdlib script used locally and in .github/workflows/release.yml.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import zipfile

EXPECTED_PACKAGE = "io.github.shaheqing.chatdemo"
EXPECTED_RELEASE_CERT_SHA256 = (
    "65D69C076F483C0D29392436DC0ACD1A8CFCC6F5BD24F460320D14CC11356A28"
)


def fail(msg: str) -> "NoReturn":
    raise SystemExit(f"RELEASE CHECK FAILED: {msg}")


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def decode_console(b: bytes) -> str:
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        return b.decode("mbcs", "replace") if os.name == "nt" else b.decode("utf-8", "replace")


def run_cmd(args: list[str], timeout: int = 120) -> str:
    cmd = [str(a) for a in args]
    if os.name == "nt" and cmd[0].lower().endswith(".bat"):
        cmd = ["cmd.exe", "/d", "/c", *cmd]
    p = subprocess.run(cmd, capture_output=True, timeout=timeout)
    out = decode_console(p.stdout)
    err = decode_console(p.stderr)
    if p.returncode != 0:
        fail(f"command failed ({p.returncode}): {cmd[:3]}\nstdout:\n{out}\nstderr:\n{err}")
    return out + ("\n" + err if err else "")


def run_ps_json(script: str) -> object:
    out = run_cmd(
        ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
        timeout=60,
    )
    try:
        return json.loads(out.strip())
    except json.JSONDecodeError:
        fail(f"PowerShell did not return valid JSON:\n{out}")


def ps_str(s: str | Path) -> str:
    return "'" + str(s).replace("'", "''") + "'"


def find_android_sdk(repo: Path) -> Path:
    for key in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        v = os.environ.get(key)
        if v and Path(v).is_dir():
            return Path(v)
    lp = repo / "local.properties"
    if lp.is_file():
        text = lp.read_text(encoding="utf-8", errors="ignore")
        m = re.search(r"^sdk\.dir\s*=\s*(.+)$", text, re.M)
        if m:
            raw = m.group(1).strip().replace("\\:", ":").replace("\\\\", "\\")
            p = Path(raw)
            if p.is_dir():
                return p
    fail("Android SDK location not found (set ANDROID_HOME or local.properties sdk.dir)")


def sdk_tool(sdk: Path, name: str) -> Path:
    bt_dir = sdk / "build-tools"
    if not bt_dir.is_dir():
        fail(f"build-tools directory missing: {bt_dir}")
    versions = sorted(
        (p for p in bt_dir.iterdir() if p.is_dir()),
        key=lambda p: tuple(int(x) if x.isdigit() else 0 for x in re.split(r"[.\-]", p.name)),
        reverse=True,
    )
    for d in versions:
        for candidate in (d / name, d / f"{name}.exe", d / f"{name}.bat"):
            if candidate.is_file():
                return candidate
    fail(f"{name} not found in {bt_dir}")


def rel_tree(root: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for p in sorted(root.rglob("*")):
        if p.is_file():
            out[p.relative_to(root).as_posix()] = sha256_file(p)
    return out


def norm_text_bytes(b: bytes) -> bytes:
    return b.replace(b"\r\n", b"\n")


def check_pe_and_sig(path: Path) -> dict:
    script = (
        f"$i = Get-Item -LiteralPath {ps_str(path)}; "
        "$s = (Get-AuthenticodeSignature -LiteralPath $i.FullName).Status.ToString(); "
        "[pscustomobject]@{ FileVersion=([string]$i.VersionInfo.FileVersion).Trim(); "
        "ProductVersion=([string]$i.VersionInfo.ProductVersion).Trim(); "
        "CompanyName=([string]$i.VersionInfo.CompanyName).Trim(); "
        "FileDescription=([string]$i.VersionInfo.FileDescription).Trim(); "
        "Signature=$s } | ConvertTo-Json -Compress"
    )
    info = run_ps_json(script)
    assert isinstance(info, dict), info
    return info


def check_version_info(app_exe_info: dict, setup_info: dict, version: str) -> None:
    expected_file = f"{version}.0"
    if not str(app_exe_info.get("FileVersion", "")).startswith(version):
        fail(f"ChatDemo.exe FileVersion mismatch: {app_exe_info}")
    if app_exe_info.get("CompanyName") != "ShaHeqing":
        fail(f"ChatDemo.exe CompanyName mismatch: {app_exe_info}")
    if app_exe_info.get("Signature") != "NotSigned":
        fail(f"Expected unsigned desktop EXE (until code signing is configured): {app_exe_info}")
    if str(setup_info.get("FileVersion", "")).strip() != expected_file:
        fail(f"Setup EXE FileVersion must be {expected_file}, got {setup_info}")
    if str(setup_info.get("ProductVersion", "")).strip() != version:
        fail(f"Setup EXE ProductVersion must be {version}, got {setup_info}")
    if setup_info.get("CompanyName") != "ShaHeqing" or setup_info.get("Signature") != "NotSigned":
        fail(f"Setup EXE metadata/signature mismatch: {setup_info}")


def check_android(repo: Path, version: str, version_code: str) -> dict:
    apk = repo / "app" / "build" / "outputs" / "apk" / "release" / "app-release.apk"
    if not apk.is_file():
        fail(f"Release APK missing: {apk}")
    sdk = find_android_sdk(repo)
    aapt = sdk_tool(sdk, "aapt")
    apksigner = sdk_tool(sdk, "apksigner")

    badging = run_cmd([aapt, "dump", "badging", apk])
    m = re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", badging)
    if not m:
        fail(f"Could not parse aapt badging package line:\n{badging[:1000]}")
    pkg, vc, vn = m.groups()
    if (pkg, vc, vn) != (EXPECTED_PACKAGE, version_code, version):
        fail(f"APK package/version mismatch: got {(pkg, vc, vn)}")
    if "application-debuggable" in badging:
        fail("Release APK is marked application-debuggable!")
    if "sdkVersion:'24'" not in badging or "targetSdkVersion:'35'" not in badging:
        fail(f"Unexpected min/target SDK in badging")

    xml = run_cmd([aapt, "dump", "xmltree", apk, "AndroidManifest.xml"])
    ab = re.search(r"android:allowBackup[^\n]*\(type 0x12\)0x0(?:\s|$)", xml)
    if not ab:
        fail(f"Expected android:allowBackup=false in binary manifest (allowBackup line not false)")
    for attr in ("dataExtractionRules", "fullBackupContent"):
        if f"android:{attr}" not in xml:
            fail(f"Expected android:{attr} reference in binary manifest")

    sig_out = run_cmd([apksigner, "verify", "--verbose", "--print-certs", apk])
    if "Verified using v2 scheme (APK Signature Scheme v2): true" not in sig_out:
        fail(f"APK v2 signature not verified:\n{sig_out}")
    cert_vals = re.findall(r"certificate SHA-256 digest:\s*([0-9a-fA-F]{64})", sig_out)
    if not cert_vals or any(v.upper() != EXPECTED_RELEASE_CERT_SHA256 for v in cert_vals):
        fail(f"APK signer certificate does not match dedicated release key:\n{sig_out}")

    # Verify assets inside APK match repo assets (normalizing text line endings), plus notices resource.
    assets_root = repo / "app" / "src" / "main" / "assets"
    repo_assets = rel_tree(assets_root)
    z = zipfile.ZipFile(apk)
    z_names = set(z.namelist())
    missing = [p for p in repo_assets if f"assets/{p}" not in z_names]
    if missing:
        fail(f"APK missing {len(missing)} asset files, sample: {missing[:5]}")

    text_exts = {".html", ".css", ".js", ".json", ".svg", ".txt"}
    for rel, expected_hash in repo_assets.items():
        raw = z.read(f"assets/{rel}")
        if Path(rel).suffix.lower() in text_exts or rel == "LICENSE":
            raw_cmp = norm_text_bytes(raw)
            repo_cmp = norm_text_bytes((assets_root / rel).read_bytes())
            if sha256_bytes(raw_cmp) != sha256_bytes(repo_cmp):
                fail(f"APK asset content differs from repo: {rel}")
        elif sha256_bytes(raw) != expected_hash:
            fail(f"APK binary asset differs from repo: {rel}")

    main_js = [n for n in z.namelist() if n.startswith("assets/static/js/main.") and n.endswith(".js")]
    if len(main_js) != 1:
        fail(f"Expected exactly one bundled main.*.js in APK, found {main_js}")

    notice_entries = []
    for n in z.namelist():
        if n.startswith("res/") and not n.endswith("/"):
            data = z.read(n)
            if len(data) > 500_000 and b"THIRD-PARTY NOTICES" in data[:4000] and b"SECTION 5. ANDROID RUNTIME DEPENDENCIES" in data:
                if b"Copyright (c) 2026 ShaHeqing" in data and b"Copyright (c) 2026 DeepSeek" in data:
                    notice_entries.append((n, len(data)))
    if len(notice_entries) != 1:
        fail(f"Expected bundled license/notices resource in APK, found {notice_entries}")

    return {
        "apk": str(apk),
        "size": apk.stat().st_size,
        "package": pkg,
        "versionCode": vc,
        "versionName": vn,
        "signerCertSha256": EXPECTED_RELEASE_CERT_SHA256,
        "noticesResource": notice_entries[0][0],
        "noticesBytes": notice_entries[0][1],
        "assetCountVerified": len(repo_assets),
    }


def check_desktop(repo: Path, version: str) -> dict:
    pub = repo / "desktop" / "dist" / "publish"
    exe = pub / "ChatDemo.exe"
    if not exe.is_file():
        fail(f"Published ChatDemo.exe missing: {exe}")
    www = pub / "wwwroot"
    scripts = pub / "scripts"
    lics = pub / "Licenses"

    src_assets = rel_tree(repo / "app" / "src" / "main" / "assets")
    pub_www = rel_tree(www)
    if pub_www != src_assets:
        missing = sorted(set(src_assets) - set(pub_www))
        extra = sorted(set(pub_www) - set(src_assets))
        diff = [k for k in src_assets.keys() & pub_www.keys() if src_assets[k] != pub_www[k]]
        fail(f"Publish wwwroot mismatch vs assets: missing={missing[:5]} extra={extra[:5]} diff={diff[:5]}")

    src_scripts = {p.name: sha256_file(p) for p in (repo / "app" / "src" / "main" / "res" / "raw").glob("*.js")}
    pub_scripts = rel_tree(scripts)
    if pub_scripts != src_scripts:
        fail(f"Publish scripts mismatch vs raw scripts: {list(pub_scripts)}")

    for name in ("LICENSE", "THIRD_PARTY_NOTICES"):
        lp = lics / name
        rp = repo / name
        if not lp.is_file() or sha256_file(lp) != sha256_file(rp):
            fail(f"Desktop publish Licenses missing or mismatched: {name}")

    # Single-file host must not embed loose static assets into its internal bundle.
    exe_bytes = exe.read_bytes()
    ttf_names = [Path(k).name for k in src_assets if k.endswith(".ttf")]
    if len(ttf_names) != 20:
        fail(f"Expected 20 source TTF fonts, found {len(ttf_names)}")
    for name in ttf_names + [f"wwwroot/static/media/{n}" for n in ttf_names]:
        if name.encode("ascii") in exe_bytes:
            fail(f"TTF font asset is still embedded inside single-file EXE: {name}")
    main_js_name = Path(next(k for k in src_assets if k.startswith("static/js/main."))).name
    if main_js_name.encode("ascii") in exe_bytes:
        fail(f"Main web bundle JS is embedded inside EXE instead of loose: {main_js_name}")

    tfm = re.search(rb'"tfm"\s*:\s*"([^"]+)"', exe_bytes)
    rt = re.search(rb'"name"\s*:\s*"Microsoft\.NETCore\.App"\s*,\s*"version"\s*:\s*"([^"]+)"', exe_bytes)
    wrt = re.search(rb'"name"\s*:\s*"Microsoft\.WindowsDesktop\.App"\s*,\s*"version"\s*:\s*"([^"]+)"', exe_bytes)
    tfm_v = tfm.group(1).decode() if tfm else None
    rt_v = rt.group(1).decode() if rt else None
    wrt_v = wrt.group(1).decode() if wrt else None
    if tfm_v != "net10.0" or not (rt_v or "").startswith("10.0.") or not (wrt_v or "").startswith("10.0."):
        fail(f"Desktop runtime is not active .NET 10: tfm={tfm_v}, runtime={rt_v}, desktop={wrt_v}")

    app_info = check_pe_and_sig(exe)
    setup_exe = repo / "desktop" / "dist" / f"ChatDemo-Setup-v{version}.exe"
    if not setup_exe.is_file() or setup_exe.stat().st_size < 10_000_000:
        fail(f"Windows installer missing or suspiciously small: {setup_exe}")
    setup_info = check_pe_and_sig(setup_exe)
    check_version_info(app_info, setup_info, version)

    return {
        "setupExe": str(setup_exe),
        "setupSize": setup_exe.stat().st_size,
        "tfm": tfm_v,
        "runtimeVersion": rt_v,
        "windowsDesktopRuntime": wrt_v,
        "wwwrootFiles": len(pub_www),
        "ttfFontsLoose": len(ttf_names),
        "licensesPresent": True,
        "appVersionInfo": app_info,
        "setupVersionInfo": setup_info,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo-root", default=str(Path(__file__).resolve().parents[1]))
    ap.add_argument("--expected-sha", default="")
    ap.add_argument("--tag", default="")
    ap.add_argument("--check-clean-git", action="store_true")
    ap.add_argument("--stage-dir", default="", help="Optional directory to populate with verified assets + SHA256SUMS.txt")
    args = ap.parse_args()

    repo = Path(args.repo_root).resolve()
    if args.check_clean_git or args.expected_sha:
        head = subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=repo, text=True
        ).strip()
        if args.expected_sha and head != args.expected_sha:
            fail(f"HEAD {head} != expected SHA {args.expected_sha}")
    if args.check_clean_git:
        status = subprocess.check_output(
            ["git", "status", "--porcelain", "--untracked-files=all"], cwd=repo, text=True
        )
        if status.strip():
            fail(f"Git working tree is not clean:\n{status}")

    bg = (repo / "app" / "build.gradle.kts").read_text(encoding="utf-8")
    vc_m = re.search(r"versionCode\s*=\s*(\d+)", bg)
    vn_m = re.search(r'versionName\s*=\s*"([^"]+)"', bg)
    if not vc_m or not vn_m:
        fail("Could not parse versionCode/versionName in app/build.gradle.kts")
    version_code, version = vc_m.group(1), vn_m.group(1)

    csproj = (repo / "desktop" / "ChatDemo.Desktop" / "ChatDemo.Desktop.csproj").read_text(encoding="utf-8")
    cs_v = re.search(r"<Version>([^<]+)</Version>", csproj)
    if not cs_v or cs_v.group(1) != version:
        fail(f".csproj <Version> ({cs_v.group(1) if cs_v else None}) != Android versionName {version}")
    if "<TargetFramework>net10.0-windows</TargetFramework>" not in csproj:
        fail("Desktop TargetFramework is not net10.0-windows")

    iss = (repo / "desktop" / "installer.iss").read_text(encoding="utf-8")
    iss_v = re.search(r'#define\s+MyAppVersion\s+"([^"]+)"', iss)
    if not iss_v or iss_v.group(1) != version:
        fail(f"installer.iss MyAppVersion != {version}")

    if 'applicationId = "io.github.shaheqing.chatdemo"' not in bg:
        fail("Unexpected applicationId in app/build.gradle.kts")
    if 'signingConfigs.getByName("debug")' in bg:
        fail("Release build references debug signing config")
    if "isDebuggable = false" not in bg:
        fail("Release build must explicitly set isDebuggable = false")

    lock_file = repo / "desktop" / "ChatDemo.Desktop" / "packages.lock.json"
    if not lock_file.is_file():
        fail("NuGet packages.lock.json is missing")

    if args.tag:
        expected_tag_version = args.tag[1:] if args.tag.startswith("v") else args.tag
        if expected_tag_version != version:
            fail(f"Tag {args.tag} does not match project version {version}")
        tag_commit = subprocess.check_output(
            ["git", "rev-parse", f"{args.tag}^{{commit}}"], cwd=repo, text=True
        ).strip()
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=repo, text=True).strip()
        if tag_commit != head:
            fail(f"Tag {args.tag} commit {tag_commit} != checked-out HEAD {head}")

    android_info = check_android(repo, version, version_code)
    desktop_info = check_desktop(repo, version)

    report = {
        "version": version,
        "versionCode": int(version_code),
        "android": android_info,
        "desktop": desktop_info,
    }

    if args.stage_dir:
        stage = Path(args.stage_dir).resolve()
        if stage.exists():
            shutil.rmtree(stage)
        stage.mkdir(parents=True)
        apk_dst = stage / f"ChatDemo-v{version}.apk"
        exe_dst = stage / f"ChatDemo-Setup-v{version}.exe"
        shutil.copy2(android_info["apk"], apk_dst)
        shutil.copy2(desktop_info["setupExe"], exe_dst)
        sums = []
        for f in sorted(stage.iterdir(), key=lambda p: p.name):
            sums.append(f"{sha256_file(f)}  {f.name}")
        (stage / "SHA256SUMS.txt").write_text("\n".join(sums) + "\n", encoding="utf-8")
        report["staged"] = sorted(p.name for p in stage.iterdir())

    print(json.dumps(report, ensure_ascii=False, indent=2))
    print("ALL RELEASE CHECKS PASSED", version)


if __name__ == "__main__":
    main()
