using System.Security.Principal;

namespace ChatDemo.Desktop;

internal static class Elevation
{
    /// <summary>
    /// True when the process runs with an elevated (administrator) token.
    /// </summary>
    public static bool IsRunningElevated()
    {
        using WindowsIdentity identity = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }
}
