using System.Windows;

namespace ChatDemo.Desktop;

public partial class App : Application
{
    private Mutex? _instanceMutex;

    protected override void OnStartup(StartupEventArgs e)
    {
        // CHATDEMO_USER_DATA_DIR isolates test runs (separate profile folder,
        // no single-instance lock) so they can run next to the real app.
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("CHATDEMO_USER_DATA_DIR")))
        {
            // Two instances would fight over the same WebView2 profile folder.
            var mutex = new Mutex(initiallyOwned: true, "Local\\ChatDemo.Desktop", out bool createdNew);
            if (!createdNew)
            {
                mutex.Dispose();
                MessageBox.Show("Chat Demo 已在运行中。", "Chat Demo",
                    MessageBoxButton.OK, MessageBoxImage.Information);
                Shutdown();
                return;
            }
            _instanceMutex = mutex;
        }

        base.OnStartup(e);
        var window = new MainWindow();
        MainWindow = window;
        window.Show();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        if (_instanceMutex is not null)
        {
            _instanceMutex.ReleaseMutex();
            _instanceMutex.Dispose();
        }
        base.OnExit(e);
    }
}
