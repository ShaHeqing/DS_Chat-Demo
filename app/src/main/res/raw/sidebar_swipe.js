/*
 * Sidebar swipe gestures for the Chat Demo WebView shell.
 *
 * The web bundle is prebuilt, and its sidebar has no transition of its own.
 * This script (injected by MainActivity) adds:
 *
 *   - narrow layouts (< 768px, portrait phones): the sidebar is a mobile
 *     overlay drawer mounted lazily; it is moved with translateX()
 *   - wide layouts (>= 768px, landscape phones and tablets): the sidebar is a
 *     permanent flex column; it is moved with a negative margin-left so the
 *     chat area expands and contracts with it
 *
 * Both layouts support:
 *
 *   - closed: swipe right anywhere on the page to pull the sidebar in
 *             (text fields, horizontal scrollers and modal dialogs are ignored)
 *   - open:   swipe left anywhere on the page to push it out
 *
 * The sidebar follows the finger 1:1. On release it settles with a
 * velocity-aware spring. A new touch during the spring freezes it exactly
 * where it is, so it can be grabbed and dragged either way instead of waiting
 * for the animation to finish. Taps and vertical scrolling are left untouched.
 */
(function () {
    'use strict';

    if (window.__chatDemoSidebarSwipeInstalled) {
        return;
    }
    window.__chatDemoSidebarSwipeInstalled = true;

    var CLAIM_DX = 16;           // horizontal travel before the gesture is claimed
    var CLAIM_RATIO = 1.4;       // horizontal travel must beat vertical by this factor
    var LONG_PRESS_MS = 600;     // slower starts are treated as text selection, not a swipe
    var OPEN_THRESHOLD = 0.38;   // release past this fraction of the width opens
    var FLING_VELOCITY = 0.35;   // px per ms
    var SPRING_STIFFNESS = 1200; // 1/s^2
    var SPRING_DAMPING = 2 * Math.sqrt(SPRING_STIFFNESS); // critically damped
    var SPRING_REST_DISTANCE = 1;     // px
    var SPRING_REST_VELOCITY = 60;    // px per second
    var MAX_SPRING_STEP = 0.008;      // seconds per integration step
    var SWIPE_CLASS = 'chatdemo-sidebar-swiping';
    // The web app uses this exact query to choose between the mobile drawer
    // and the permanent desktop sider.
    var DESKTOP_QUERY = '(min-width: 768px)';
    var layoutMedia = window.matchMedia ? window.matchMedia(DESKTOP_QUERY) : null;

    var gesture = null;
    var animation = null;
    var animationToken = 0;
    var pendingUnmountTimer = 0;
    var pendingUnmountToken = 0;
    var pendingRelease = null;
    var pendingReleaseTimer = 0;
    var suppressClickUntil = 0;
    var tapClickGuardUntil = 0;
    var tapClickGuardElement = null;
    var pendingOpenTap = null;
    var observer = null;

    function now() {
        return window.performance && window.performance.now
            ? window.performance.now()
            : Date.now();
    }

    function findButton(patterns) {
        var buttons = document.getElementsByTagName('button');
        for (var i = 0; i < buttons.length; i++) {
            var label = buttons[i].getAttribute('aria-label') || '';
            for (var j = 0; j < patterns.length; j++) {
                if (patterns[j].test(label)) {
                    return buttons[i];
                }
            }
        }
        return null;
    }

    function openButton() {
        return findButton([/open\s*sidebar/i, /打开边栏/, /展开边栏/]);
    }

    function closeButton() {
        return findButton([/close\s*sidebar/i, /收起边栏/, /关闭边栏/]);
    }

    function isDesktopLayout() {
        return layoutMedia ? layoutMedia.matches : window.innerWidth >= 768;
    }

    // The mobile drawer and its mask share the "drawer" prefix, but the mask
    // is "drawerMask-..." so it does not match this selector.
    function mobileDrawer() {
        return document.querySelector('[class*="drawer-"]:not([class*="drawerMask-"])');
    }

    function desktopSider() {
        // The mobile drawer reuses the same sider component with an extra
        // "mobile-" class; only the wide-layout flex child is animatable here.
        return document.querySelector('[class*="sider-"]:not([class*="mobile-"])');
    }

    function activeSidebar() {
        return isDesktopLayout() ? desktopSider() : mobileDrawer();
    }

    function mask() {
        return document.querySelector('[class*="drawerMask-"]');
    }

    function isOpen() {
        return !!activeSidebar();
    }

    function hasBlockingOverlay() {
        return !!document.querySelector(
            '[role="dialog"],[aria-modal="true"],[role="menu"],[role="listbox"]');
    }

    function isTextEntry(element) {
        if (!element || !element.closest) {
            return false;
        }
        return !!element.closest(
            'input,textarea,select,[contenteditable]:not([contenteditable="false"]),' +
            '[role="textbox"]');
    }

    // Opening or closing the sidebar dismisses the IME and ends editing: a
    // focused text field would otherwise keep the caret blinking, and WebView
    // re-shows the keyboard for a still-focused field whenever a handled touch
    // ends with preventDefault().
    function blurActiveInput() {
        var active = document.activeElement;
        if (active && active !== document.body && isTextEntry(active)
                && typeof active.blur === 'function') {
            active.blur();
        }
    }

    function isHorizontalScroller(element) {
        var node = element;
        while (node && node !== document.body && node !== document.documentElement) {
            var style = window.getComputedStyle(node);
            var overflowX = style.overflowX;
            if ((overflowX === 'auto' || overflowX === 'scroll')
                    && node.scrollWidth > node.clientWidth + 2) {
                return true;
            }
            node = node.parentElement;
        }
        return false;
    }

    function canStartOpenSwipe(target) {
        if (!openButton() || hasBlockingOverlay()) {
            return false;
        }
        if (isTextEntry(target) || isHorizontalScroller(target)) {
            return false;
        }
        return true;
    }

    function canStartCloseSwipe(target) {
        if (!isDesktopLayout()) {
            // The mobile drawer owns a full-screen mask, so every touch outside
            // the drawer is a close gesture.
            return true;
        }
        if (hasBlockingOverlay()) {
            return false;
        }
        if (isTextEntry(target) || isHorizontalScroller(target)) {
            return false;
        }
        return true;
    }

    // In the wide layout the collapsed sidebar is represented by a small
    // floating button group. Clicking its open button unmounts the whole group
    // immediately, so a tracked swipe starting inside it would lose its touch
    // target and freeze mid-animation. Treat that area as buttons: taps open
    // with the spring animation, and a right swipe opens immediately.
    function isInsideCollapsedGroup(target) {
        return !!(isDesktopLayout() && target && target.closest
                && target.closest('[class*="collapsed-"]'));
    }

    function isOpenButtonTarget(target) {
        var button = openButton();
        return !!(button && target && target.closest
                && target.closest('button') === button);
    }

    function translateX(element) {
        var transform = window.getComputedStyle(element).transform;
        if (!transform || transform === 'none') {
            return 0;
        }
        var match = transform.match(/^matrix(3d)?\((.+)\)$/);
        if (!match) {
            return 0;
        }
        var values = match[2].split(',');
        var x = parseFloat(match[1] ? values[12] : values[4]);
        return isNaN(x) ? 0 : x;
    }

    function clamp(value, min, max) {
        return value < min ? min : (value > max ? max : value);
    }

    function isAttached(element) {
        return !!(element && document.documentElement
                && document.documentElement.contains(element));
    }

    function readPosition(element) {
        if (isDesktopLayout()) {
            var margin = parseFloat(window.getComputedStyle(element).marginLeft);
            return isNaN(margin) ? 0 : margin;
        }
        return translateX(element);
    }

    function writePosition(element, x) {
        element.style.transition = 'none';
        if (isDesktopLayout()) {
            // A flex item with width W and margin-left -W occupies no space and
            // is clipped by the frame, so the main column expands to full width.
            element.style.willChange = 'margin-left';
            element.style.marginLeft = x + 'px';
        } else {
            element.style.willChange = 'transform';
            element.style.transform = 'translate3d(' + x + 'px, 0, 0)';
        }
    }

    function finishPosition(element) {
        element.style.transition = '';
        element.style.willChange = '';
        if (isDesktopLayout()) {
            // Back to the natural margin; the sider stays fully open.
            element.style.marginLeft = '';
        }
    }

    function clearPosition(element) {
        element.style.transition = '';
        element.style.willChange = '';
        element.style.marginLeft = '';
        element.style.transform = '';
    }

    function setSwiping(on) {
        if (on) {
            document.documentElement.classList.add(SWIPE_CLASS);
        } else {
            document.documentElement.classList.remove(SWIPE_CLASS);
        }
    }

    function sidebarWidth(element) {
        if (element) {
            var measured = element.getBoundingClientRect().width;
            if (measured > 0) {
                return measured;
            }
        }
        if (isDesktopLayout()) {
            // Matches .sider-ac14ac: width 261px.
            return Math.min(261, window.innerWidth);
        }
        // Matches .mobile-ac14ac: width 300px; max-width calc(100vw - 48px)
        return Math.min(300, window.innerWidth - 48);
    }

    function clearPendingRelease() {
        if (pendingReleaseTimer) {
            clearTimeout(pendingReleaseTimer);
            pendingReleaseTimer = 0;
        }
        pendingRelease = null;
    }

    function cancelPendingUnmount() {
        pendingUnmountToken++;
        if (pendingUnmountTimer) {
            clearTimeout(pendingUnmountTimer);
            pendingUnmountTimer = 0;
        }
    }

    function cancelAnimation() {
        animationToken++;
        if (animation) {
            if (animation.raf) {
                cancelAnimationFrame(animation.raf);
            }
            animation = null;
        }
        cancelPendingUnmount();
    }

    function scheduleUnmount(element) {
        cancelPendingUnmount();
        var token = pendingUnmountToken;
        pendingUnmountTimer = setTimeout(function () {
            pendingUnmountTimer = 0;
            if (token !== pendingUnmountToken) {
                return;
            }
            var openSidebar = element && isAttached(element)
                ? element
                : activeSidebar();
            if (!openSidebar) {
                return;
            }
            var width = sidebarWidth(openSidebar);
            // The mobile mask owns the app's close action; the desktop sider
            // has a close button in its header. A programmatic click is not
            // intercepted by the click handler below (it is not trusted).
            var clickTarget = isDesktopLayout() ? null : mask();
            if (!clickTarget) {
                clickTarget = closeButton();
            }
            if (clickTarget) {
                clickTarget.click();
            }
            setTimeout(function () {
                if (token !== pendingUnmountToken) {
                    return;
                }
                // Only finish the sidebar that was being closed; a new one may
                // have been opened in the meantime.
                var stillOpen = activeSidebar();
                if (stillOpen && stillOpen === openSidebar) {
                    if (isDesktopLayout()) {
                        // Keep it off-screen instead of snapping it back open
                        // if the app ignored the first close request.
                        writePosition(stillOpen, -width);
                    } else {
                        clearPosition(stillOpen);
                    }
                    var fallback = closeButton();
                    if (fallback) {
                        fallback.click();
                    }
                }
            }, 120);
        }, 0);
    }

    /**
     * Runs a critically damped spring from the sidebar's current position to
     * target. velocity is in px/ms and carries the finger's fling into the
     * animation. At the closed edge the sidebar is handed back to the app once
     * it is fully off-screen.
     */
    function springTo(element, target, velocity) {
        if (!element || !isAttached(element)) {
            return;
        }
        cancelAnimation();

        var width = sidebarWidth(element);
        var min = -width;
        target = clamp(target, min, 0);

        var x = readPosition(element);
        var v = (velocity || 0) * 1000;
        var token = animationToken;
        var last = now();
        var anim = {element: element, target: target, token: token, raf: 0};
        animation = anim;
        writePosition(element, x);

        function frame(t) {
            if (!animation || animation.token !== token) {
                return;
            }
            if (!isAttached(element) || element !== activeSidebar()) {
                animation = null;
                return;
            }

            var dt = (t - last) / 1000;
            last = t;
            if (!isFinite(dt) || dt <= 0) {
                dt = 1 / 60;
            }
            dt = Math.min(dt, 0.05);

            var steps = Math.max(1, Math.ceil(dt / MAX_SPRING_STEP));
            var h = dt / steps;
            for (var i = 0; i < steps; i++) {
                var acceleration = -SPRING_STIFFNESS * (x - target)
                        - SPRING_DAMPING * v;
                v += acceleration * h;
                x += v * h;
                if (x > 0) {
                    x = 0;
                    if (v > 0) {
                        v = 0;
                    }
                } else if (x < min) {
                    x = min;
                    if (v < 0) {
                        v = 0;
                    }
                }
            }

            writePosition(element, x);

            if (Math.abs(x - target) < SPRING_REST_DISTANCE
                    && Math.abs(v) < SPRING_REST_VELOCITY) {
                writePosition(element, target);
                if (target >= -0.01) {
                    finishPosition(element);
                } else {
                    element.style.willChange = '';
                }
                animation = null;
                anim.raf = 0;
                if (target <= min + 0.01) {
                    scheduleUnmount(element);
                }
                return;
            }
            anim.raf = requestAnimationFrame(frame);
        }

        anim.raf = requestAnimationFrame(frame);
    }

    function sampleVelocity(g) {
        var samples = g.samples;
        if (!samples || samples.length < 2) {
            return 0;
        }
        var last = samples[samples.length - 1];
        if (now() - last.t > 80) {
            return 0;
        }
        var first = last;
        for (var i = samples.length - 2; i >= 0; i--) {
            if (last.t - samples[i].t > 80) {
                break;
            }
            first = samples[i];
        }
        var dt = last.t - first.t;
        return dt > 0 ? (last.x - first.x) / dt : 0;
    }

    function targetFor(g, element) {
        var width = g.width || sidebarWidth(element);
        var x = clamp(g.x, -width, 0);
        var progress = (x + width) / width;
        var velocity = sampleVelocity(g);
        if (velocity > FLING_VELOCITY) {
            return {x: 0, width: width, velocity: velocity};
        }
        if (velocity < -FLING_VELOCITY) {
            return {x: -width, width: width, velocity: velocity};
        }
        return {
            x: progress >= OPEN_THRESHOLD ? 0 : -width,
            width: width,
            velocity: velocity
        };
    }

    function finishWithoutClaim() {
        if (!gesture) {
            return;
        }
        var g = gesture;
        gesture = null;
        setSwiping(false);
        if (g.resumeTarget !== null && g.element && isAttached(g.element)) {
            springTo(g.element, g.resumeTarget, 0);
        }
    }

    function isTap(g) {
        return Math.abs(g.lastClientX - g.startX) <= 10
            && Math.abs(g.lastClientY - g.startY) <= 10
            && now() - g.startTime < 500;
    }

    function animateOpenFromButton() {
        var button = openButton();
        if (!button) {
            return false;
        }
        blurActiveInput();
        cancelPendingUnmount();
        clearPendingRelease();
        pendingRelease = {target: 0, velocity: 0, width: sidebarWidth()};
        pendingReleaseTimer = setTimeout(function () {
            pendingReleaseTimer = 0;
            pendingRelease = null;
        }, 800);
        button.click();
        return true;
    }

    /**
     * WebView delays synthetic clicks by ~300ms. Handling taps that toggle the
     * sidebar in touchend makes the buttons feel immediate; the delayed click
     * is suppressed afterwards.
     */
    function guardTapClick(element) {
        tapClickGuardUntil = now() + 600;
        tapClickGuardElement = element;
    }

    function handleTapToggle(g) {
        if (!isTap(g)) {
            return false;
        }
        var target = g.target;
        if (!target || !target.closest) {
            return false;
        }
        if (!isOpen()) {
            var openBtn = openButton();
            if (openBtn && target.closest('button') === openBtn) {
                guardTapClick(openBtn);
                return animateOpenFromButton();
            }
            return false;
        }
        var closeBtn = closeButton();
        if ((closeBtn && target.closest('button') === closeBtn)
                || target.closest('[class*="drawerMask-"]')) {
            // The drawer (and possibly the mask) unmounts before the delayed
            // click arrives; suppress it globally so it cannot hit the page.
            suppressClickUntil = now() + 500;
            return closeWithAnimation();
        }
        return false;
    }

    function abortGesture() {
        if (!gesture) {
            return;
        }
        var g = gesture;
        var element = g.element || activeSidebar();
        if (g.claimed && element && isAttached(element)) {
            var target = targetFor(g, element);
            gesture = null;
            setSwiping(false);
            springTo(element, target.x, target.velocity);
            return;
        }
        finishWithoutClaim();
    }

    function onTouchStart(event) {
        if (event.touches.length !== 1) {
            pendingOpenTap = null;
            abortGesture();
            return;
        }

        var touch = event.touches[0];
        var target = touch.target || event.target;
        var open = isOpen();
        var mode = null;
        pendingOpenTap = null;
        if (open) {
            if (canStartCloseSwipe(target)) {
                mode = 'drag';
            }
        } else if (isInsideCollapsedGroup(target)) {
            if (isOpenButtonTarget(target)) {
                pendingOpenTap = {
                    startX: touch.clientX,
                    startY: touch.clientY,
                    startTime: now()
                };
            }
            return;
        } else if (canStartOpenSwipe(target)) {
            mode = 'open';
        }
        if (!mode) {
            return;
        }

        // A previous close may still have its fallback unmount scheduled;
        // starting a new gesture supersedes it, even when the sidebar is gone.
        cancelPendingUnmount();
        clearPendingRelease();

        var element = open ? activeSidebar() : null;
        var width = element ? sidebarWidth(element) : sidebarWidth();
        var base = element ? readPosition(element) : -width;
        var resumeTarget = null;

        if (element) {
            if (animation) {
                // Freeze a settle animation where it is; this touch will decide
                // whether to continue it or drag the sidebar the other way.
                resumeTarget = animation.target;
                base = readPosition(element);
                cancelAnimation();
                writePosition(element, base);
            } else {
                // If the close animation just finished, keep the sidebar around
                // so it can be pulled back before the app unmounts it.
                cancelPendingUnmount();
                base = readPosition(element);
                if (base <= -width + 0.5) {
                    resumeTarget = -width;
                }
            }
        }

        var time = now();
        gesture = {
            mode: mode,
            startX: touch.clientX,
            startY: touch.clientY,
            startTime: time,
            target: target,
            lastClientX: touch.clientX,
            lastClientY: touch.clientY,
            samples: [{t: time, x: touch.clientX}],
            claimed: false,
            element: element,
            width: width,
            base: base,
            x: base,
            resumeTarget: resumeTarget
        };
    }

    function onTouchMove(event) {
        if (pendingOpenTap) {
            if (event.touches.length !== 1) {
                pendingOpenTap = null;
                return;
            }
            var pendingTouch = event.touches[0];
            var pendingDx = pendingTouch.clientX - pendingOpenTap.startX;
            var pendingDy = pendingTouch.clientY - pendingOpenTap.startY;
            if (pendingDx > CLAIM_DX
                    && pendingDx > Math.abs(pendingDy) * CLAIM_RATIO) {
                // The button is about to unmount, so it cannot drive a tracked
                // gesture; open with the same spring instead of freezing.
                pendingOpenTap = null;
                suppressClickUntil = now() + 500;
                animateOpenFromButton();
                event.preventDefault();
                event.stopPropagation();
            } else if (Math.abs(pendingDy) > CLAIM_DX * 2) {
                // Vertical scroll: release the touch to the page.
                pendingOpenTap = null;
            }
            return;
        }

        if (!gesture) {
            return;
        }
        if (event.touches.length !== 1) {
            abortGesture();
            return;
        }

        var touch = event.touches[0];
        var dx = touch.clientX - gesture.startX;
        var dy = touch.clientY - gesture.startY;
        gesture.lastClientX = touch.clientX;
        gesture.lastClientY = touch.clientY;

        var time = now();
        gesture.samples.push({t: time, x: touch.clientX});
        if (gesture.samples.length > 12) {
            gesture.samples.shift();
        }

        if (!gesture.claimed) {
            var horizontal = Math.abs(dx) > Math.abs(dy) * CLAIM_RATIO;

            if (!horizontal) {
                if (Math.abs(dy) > CLAIM_DX * 2 && Math.abs(dy) > Math.abs(dx)) {
                    finishWithoutClaim();
                }
                return;
            }

            if (gesture.mode === 'open') {
                if (dx < CLAIM_DX) {
                    return;
                }
                // A long press followed by a drag is text selection, not a swipe.
                if (now() - gesture.startTime > LONG_PRESS_MS || hasBlockingOverlay()) {
                    finishWithoutClaim();
                    return;
                }
                gesture.claimed = true;
                setSwiping(true);
                blurActiveInput();

                var button = openButton();
                if (button) {
                    button.click();
                }
                var opened = activeSidebar();
                if (opened) {
                    gesture.element = opened;
                    gesture.width = sidebarWidth(opened) || gesture.width;
                    gesture.base = -gesture.width;
                    // Apply the current finger offset immediately so the first
                    // frame after mounting already matches the finger.
                    gesture.x = clamp(gesture.base + dx, -gesture.width, 0);
                    writePosition(opened, gesture.x);
                } else {
                    // React mounts the sidebar after the click; the mutation
                    // observer applies the first position before paint.
                    gesture.base = -gesture.width;
                }
            } else {
                if (Math.abs(dx) < CLAIM_DX) {
                    return;
                }
                // A long press followed by a drag is text selection, not a
                // close gesture.
                if (now() - gesture.startTime > LONG_PRESS_MS || hasBlockingOverlay()) {
                    finishWithoutClaim();
                    return;
                }
                gesture.claimed = true;
                setSwiping(true);
                blurActiveInput();
            }
        }

        event.preventDefault();
        event.stopPropagation();

        var x = clamp(gesture.base + dx, -gesture.width, 0);
        gesture.x = x;
        if (!gesture.element) {
            gesture.element = activeSidebar();
            if (gesture.element) {
                gesture.width = sidebarWidth(gesture.element) || gesture.width;
                gesture.base = -gesture.width;
                x = clamp(gesture.base + dx, -gesture.width, 0);
                gesture.x = x;
            }
        }
        if (gesture.element) {
            writePosition(gesture.element, x);
        }
    }

    function onTouchEnd(event) {
        if (pendingOpenTap) {
            var pending = pendingOpenTap;
            pendingOpenTap = null;
            var endTouch = event.changedTouches && event.changedTouches[0];
            var endDx = endTouch ? Math.abs(endTouch.clientX - pending.startX) : 0;
            var endDy = endTouch ? Math.abs(endTouch.clientY - pending.startY) : 0;
            if (endDx <= 10 && endDy <= 10 && now() - pending.startTime < 500) {
                suppressClickUntil = now() + 500;
                animateOpenFromButton();
                event.preventDefault();
                event.stopPropagation();
            }
            return;
        }

        if (!gesture) {
            return;
        }
        if (!gesture.claimed) {
            if (handleTapToggle(gesture)) {
                gesture = null;
                setSwiping(false);
                event.preventDefault();
                event.stopPropagation();
            } else {
                finishWithoutClaim();
            }
            return;
        }

        event.preventDefault();
        event.stopPropagation();

        var finished = gesture;
        gesture = null;
        setSwiping(false);
        suppressClickUntil = now() + 250;

        var element = finished.element || activeSidebar();
        var target = targetFor(finished, element);

        if (!element) {
            // The drawer has not mounted yet; finish as soon as it appears.
            clearPendingRelease();
            pendingRelease = {
                target: target.x,
                velocity: target.velocity,
                width: target.width
            };
            pendingReleaseTimer = setTimeout(function () {
                pendingReleaseTimer = 0;
                pendingRelease = null;
            }, 800);
            observeDrawerMounts();
            return;
        }

        springTo(element, target.x, target.velocity);
    }

    function onTouchCancel() {
        pendingOpenTap = null;
        abortGesture();
    }

    function onDocumentClick(event) {
        if (!event.isTrusted) {
            return;
        }
        if (now() < suppressClickUntil) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }

        var target = event.target;
        if (!target || !target.closest) {
            return;
        }

        // Swallow the delayed click WebView generates after a sidebar tap,
        // but only if it lands on the element that was already handled.
        if (tapClickGuardElement && now() < tapClickGuardUntil) {
            var sameTarget = tapClickGuardElement.tagName === 'BUTTON'
                ? target.closest('button') === tapClickGuardElement
                : target.closest('[class*="drawerMask-"]') === tapClickGuardElement;
            if (sameTarget) {
                event.preventDefault();
                event.stopPropagation();
                tapClickGuardUntil = 0;
                tapClickGuardElement = null;
                return;
            }
        }

        if (!isOpen()) {
            // Keyboard/assistive clicks: animate the drawer in, just like a tap.
            var openBtn = openButton();
            if (openBtn && target.closest('button') === openBtn) {
                event.preventDefault();
                event.stopPropagation();
                animateOpenFromButton();
            }
            return;
        }

        // Tapping the close button or the mask animates the drawer out instead
        // of letting the app unmount it instantly.
        var closeBtn = closeButton();
        var clickedButton = target.closest('button');
        var clickedMask = target.closest('[class*="drawerMask-"]');
        if ((closeBtn && clickedButton === closeBtn) || clickedMask) {
            event.preventDefault();
            event.stopPropagation();
            closeWithAnimation();
        }
    }

    function observeDrawerMounts() {
        if (observer || !window.MutationObserver) {
            return;
        }
        observer = new MutationObserver(function () {
            var mounted = activeSidebar();

            if (gesture && gesture.mode === 'open' && !gesture.element && mounted) {
                gesture.element = mounted;
                gesture.width = sidebarWidth(mounted) || gesture.width;
                gesture.base = -gesture.width;
                gesture.x = clamp(
                    gesture.base + (gesture.lastClientX - gesture.startX),
                    -gesture.width,
                    0);
                writePosition(mounted, gesture.x);
                return;
            }

            if (pendingRelease && mounted) {
                var release = pendingRelease;
                clearPendingRelease();
                var width = sidebarWidth(mounted) || release.width;
                writePosition(mounted, -width);
                if (release.target < 0) {
                    scheduleUnmount(mounted);
                } else {
                    springTo(mounted, 0, release.velocity);
                }
            }
        });
        observer.observe(document.documentElement, {childList: true, subtree: true});
    }

    function closeWithAnimation() {
        var openSidebar = activeSidebar();
        if (!openSidebar) {
            return false;
        }
        blurActiveInput();
        springTo(openSidebar, -sidebarWidth(openSidebar), 0);
        return true;
    }

    // Used by MainActivity.onBackPressed so the system back gesture closes an
    // open sidebar (with the same animation) instead of leaving the app, and
    // by the shell when the IME is hidden to clear the text field's focus.
    window.__chatDemoSidebarSwipe = {
        isOpen: isOpen,
        close: closeWithAnimation,
        blurInput: blurActiveInput
    };

    // The script may be injected at document start, before the parser has
    // created <head> (or even <html>). Attach the DOM-dependent pieces as
    // soon as that is possible.
    function init() {
        var style = document.createElement('style');
        style.textContent =
            'html.' + SWIPE_CLASS + ',html.' + SWIPE_CLASS + ' *{' +
            '-webkit-user-select:none!important;user-select:none!important;}';
        (document.head || document.documentElement).appendChild(style);

        observeDrawerMounts();

        // Rotation switches between the mobile drawer and the desktop sider. Stop
        // any in-flight gesture/animation and drop inline offsets so a reused DOM
        // node cannot keep an old transform or margin.
        function onLayoutChange() {
            gesture = null;
            pendingOpenTap = null;
            setSwiping(false);
            cancelAnimation();
            clearPendingRelease();
            var element = activeSidebar();
            if (element) {
                clearPosition(element);
            }
        }
        if (layoutMedia) {
            if (layoutMedia.addEventListener) {
                layoutMedia.addEventListener('change', onLayoutChange);
            } else if (layoutMedia.addListener) {
                layoutMedia.addListener(onLayoutChange);
            }
        }

        document.addEventListener('touchstart', onTouchStart, {passive: true, capture: true});
        document.addEventListener('touchmove', onTouchMove, {passive: false, capture: true});
        document.addEventListener('touchend', onTouchEnd, {passive: false, capture: true});
        document.addEventListener('touchcancel', onTouchCancel, {passive: true, capture: true});
        document.addEventListener('click', onDocumentClick, true);
    }

    if (document.head) {
        init();
    } else if (document.documentElement) {
        var headObserver = new MutationObserver(function () {
            if (document.head) {
                headObserver.disconnect();
                init();
            }
        });
        headObserver.observe(document.documentElement, {childList: true});
    } else {
        document.addEventListener('DOMContentLoaded', init, {once: true});
    }
})();
