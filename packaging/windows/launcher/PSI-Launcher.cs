using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace PsiDemoLauncher
{
    internal sealed class JobObject : IDisposable
    {
        private IntPtr handle;
        private bool disposed;

        public JobObject()
        {
            handle = CreateJobObject(IntPtr.Zero, null);
            if (handle == IntPtr.Zero)
                throw new Win32Exception("无法创建 Windows Job Object。");

            var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
            info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            int length = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr pointer = Marshal.AllocHGlobal(length);
            try
            {
                Marshal.StructureToPtr(info, pointer, false);
                if (!SetInformationJobObject(handle, 9, pointer, (uint)length))
                    throw new Win32Exception("无法配置 Windows Job Object。");
            }
            finally
            {
                Marshal.FreeHGlobal(pointer);
            }
        }

        public void Add(Process process)
        {
            if (disposed || handle == IntPtr.Zero || process == null || process.HasExited)
                return;
            if (!AssignProcessToJobObject(handle, process.Handle))
                throw new Win32Exception("无法把子进程加入进程组。");
        }

        public void Terminate()
        {
            if (!disposed && handle != IntPtr.Zero)
                TerminateJobObject(handle, 1);
        }

        public void Dispose()
        {
            if (disposed)
                return;
            disposed = true;
            if (handle != IntPtr.Zero)
            {
                CloseHandle(handle);
                handle = IntPtr.Zero;
            }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(
            IntPtr job, int infoClass, IntPtr info, uint length);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateJobObject(IntPtr job, uint exitCode);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }
    }

    internal sealed class LauncherForm : Form
    {
        private readonly string packageRoot;
        private readonly string stateDir;
        private readonly JobObject job;
        private readonly Label title;
        private readonly Label detail;
        private readonly Button openButton;
        private readonly Button stopButton;
        private readonly Process pythonProcess;
        private readonly Process llamaProcess;
        private readonly string demoUrl;
        private bool stopping;

        public LauncherForm(
            string root, string url, JobObject jobObject,
            Process python, Process llama)
        {
            packageRoot = root;
            stateDir = Path.Combine(root, "state");
            demoUrl = url;
            job = jobObject;
            pythonProcess = python;
            llamaProcess = llama;

            Text = "PSI Demo 离线版";
            Width = 570;
            Height = 220;
            MinimumSize = new Size(520, 210);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = Color.FromArgb(247, 249, 252);
            Font = new Font("Microsoft YaHei UI", 9F);

            title = new Label
            {
                AutoSize = false,
                Left = 28,
                Top = 24,
                Width = 500,
                Height = 34,
                Font = new Font("Microsoft YaHei UI", 15F, FontStyle.Bold),
                Text = "PSI Demo 正在本机运行",
            };
            detail = new Label
            {
                AutoSize = false,
                Left = 30,
                Top = 68,
                Width = 500,
                Height = 48,
                ForeColor = Color.FromArgb(66, 78, 96),
                Text = "所有服务只使用本机回环地址。关闭本窗口会停止 Python、协议后端和本地模型。",
            };
            openButton = new Button
            {
                Left = 298,
                Top = 132,
                Width = 108,
                Height = 34,
                Text = "打开演示",
            };
            openButton.Click += delegate { OpenBrowser(); };
            stopButton = new Button
            {
                Left = 420,
                Top = 132,
                Width = 108,
                Height = 34,
                Text = "停止并退出",
            };
            stopButton.Click += delegate { Close(); };

            Controls.Add(title);
            Controls.Add(detail);
            Controls.Add(openButton);
            Controls.Add(stopButton);

            FormClosing += OnFormClosing;
            Shown += delegate { OpenBrowser(); };

            var timer = new System.Windows.Forms.Timer { Interval = 1500 };
            timer.Tick += delegate { CheckProcesses(); };
            timer.Start();
        }

        private void OpenBrowser()
        {
            try
            {
                Process.Start(new ProcessStartInfo(demoUrl) { UseShellExecute = true });
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "无法打开默认浏览器：" + ex.Message, Text,
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private void CheckProcesses()
        {
            if (stopping)
                return;
            if (pythonProcess == null || pythonProcess.HasExited)
            {
                detail.Text = "本地 Python 服务已退出。请查看 state/server.log。";
                openButton.Enabled = false;
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (stopping)
                return;
            stopping = true;
            try { job.Terminate(); } catch { }
            try { job.Dispose(); } catch { }
            try
            {
                string runtimeFile = Path.Combine(stateDir, "runtime.json");
                if (File.Exists(runtimeFile))
                    File.Delete(runtimeFile);
            }
            catch { }
        }
    }

    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            bool checkOnly = args.Length > 0 && args[0] == "--check";
            bool smokeOnly = args.Length > 0 && args[0] == "--smoke";
            if (!File.Exists(Path.Combine(root, "app", "server", "app.py")))
            {
                Message("离线包不完整：未找到 app/server/app.py。", checkOnly);
                return 2;
            }

            string python = FindPython(root);
            if (python == null)
            {
                Message("离线包缺少 runtime/python/python.exe。", checkOnly);
                return 2;
            }

            if (!checkOnly)
            {
                string mutexName = "PSI-Demo-" + StableHash(root);
                bool created;
                using (var mutex = new Mutex(true, mutexName, out created))
                {
                    if (!created)
                    {
                        string running = ReadRunningUrl(root);
                        if (!String.IsNullOrEmpty(running))
                            Process.Start(new ProcessStartInfo(running) { UseShellExecute = true });
                        return 0;
                    }
                    return RunApplication(root, python, smokeOnly);
                }
            }
            return 0;
        }

        private static int RunApplication(string root, string python, bool smokeOnly)
        {
            string stateDir = Path.Combine(root, "state");
            Directory.CreateDirectory(stateDir);
            int webPort = FindWebPort();
            int protocolBase = FindProtocolBase();
            int llmPort = FindFreePort(18080, 19000);

            var env = new ProcessStartInfo
            {
                FileName = python,
                Arguments = "-u server/app.py --host 127.0.0.1 --port " + webPort,
                WorkingDirectory = Path.Combine(root, "app"),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            env.EnvironmentVariables["PSI_OFFLINE"] = "1";
            env.EnvironmentVariables["PSI_REMOTE_DISABLE"] = "1";
            env.EnvironmentVariables["PSI_AGENT_LLM_USE_CODEX_CONFIG"] = "0";
            env.EnvironmentVariables["PSI_PACKAGE_ROOT"] = root;
            env.EnvironmentVariables["PSI_OFFLINE_MANIFEST"] =
                Path.Combine(root, "config", "offline-manifest.json");
            env.EnvironmentVariables["HOST"] = "127.0.0.1";
            env.EnvironmentVariables["MYPSI_PORT_BASE"] = protocolBase.ToString();
            env.EnvironmentVariables["PYTHONUNBUFFERED"] = "1";

            string qin3Dir = Path.Combine(root, "runtime", "backends", "qin3");
            string qin3 = Path.Combine(qin3Dir, "frontend.exe");
            if (File.Exists(qin3))
            {
                env.EnvironmentVariables["MYPSI_BIN"] = qin3;
                env.EnvironmentVariables["MYPSI_PATCHED"] = "1";
                env.EnvironmentVariables["MYPSI_TIMEOUT"] = "300";
            }
            PrependPath(env, qin3Dir);
            ConfigureBackendEnvironment(env, root);

            Process llama = StartLocalLlm(root, env, llmPort, stateDir);
            Process proc = new Process { StartInfo = env, EnableRaisingEvents = true };
            var logLock = new object();
            string serverLog = Path.Combine(stateDir, "server.log");
            proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
            {
                if (e.Data != null)
                    lock (logLock) File.AppendAllText(serverLog, e.Data + Environment.NewLine, Encoding.UTF8);
            };
            proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
            {
                if (e.Data != null)
                    lock (logLock) File.AppendAllText(serverLog, e.Data + Environment.NewLine, Encoding.UTF8);
            };

            JobObject job = null;
            try
            {
                job = new JobObject();
                proc.Start();
                job.Add(proc);
                if (llama != null)
                    job.Add(llama);
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                string url = "http://127.0.0.1:" + webPort + "/";
                WaitForServer(url + "api/health", 20000);
                if (smokeOnly)
                {
                    if (proc.HasExited)
                        throw new InvalidOperationException("Python 服务在冒烟检查前退出。");
                    if (llama != null)
                    {
                        string llamaHealth = env.EnvironmentVariables["PSI_AGENT_LLM_BASE_URL"]
                            .Replace("/v1", "/health");
                        if (!WaitForOptionalServer(llamaHealth, 45000))
                            throw new TimeoutException("本地模型在 45 秒内没有就绪。");
                    }
                    return 0;
                }
                File.WriteAllText(
                    Path.Combine(stateDir, "runtime.json"),
                    "{\"url\":\"" + url + "\",\"pid\":" + Process.GetCurrentProcess().Id + "}",
                    Encoding.UTF8);
                Application.Run(new LauncherForm(root, url, job, proc, llama));
                return 0;
            }
            catch (Exception ex)
            {
                var sb = new StringBuilder();
                sb.AppendLine("离线版启动失败：" + ex.Message);
                sb.AppendLine();
                sb.AppendLine("请检查压缩包是否完整解压，并查看 state/server.log。");
                Message(sb.ToString(), false);
                try { if (proc != null && !proc.HasExited) proc.Kill(); } catch { }
                try { if (llama != null && !llama.HasExited) llama.Kill(); } catch { }
                return 1;
            }
            finally
            {
                if (job != null)
                {
                    job.Terminate();
                    job.Dispose();
                }
            }
        }

        private static Process StartLocalLlm(
            string root, ProcessStartInfo demo, int port, string stateDir)
        {
            string binary = Path.Combine(root, "runtime", "llm", "llama-server.exe");
            string model = Path.Combine(
                root, "runtime", "models", "qwen2.5-3b-instruct-q4_k_m.gguf");
            if (!File.Exists(binary) || !File.Exists(model))
                return null;

            int threads = Math.Max(1, Math.Min(4, Environment.ProcessorCount - 1));
            var info = new ProcessStartInfo
            {
                FileName = binary,
                Arguments = "--host 127.0.0.1 --port " + port
                    + " -m \"" + model + "\" --ctx-size 4096 --threads " + threads
                    + " --parallel 1 --no-webui",
                WorkingDirectory = Path.GetDirectoryName(binary),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            PrependPath(info, Path.GetDirectoryName(binary));
            var process = new Process { StartInfo = info, EnableRaisingEvents = true };
            string logPath = Path.Combine(stateDir, "llama.log");
            var logLock = new object();
            DataReceivedEventHandler handler = delegate(object s, DataReceivedEventArgs e)
            {
                if (e.Data != null)
                    lock (logLock) File.AppendAllText(logPath, e.Data + Environment.NewLine, Encoding.UTF8);
            };
            process.OutputDataReceived += handler;
            process.ErrorDataReceived += handler;
            try
            {
                process.Start();
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                string baseUrl = "http://127.0.0.1:" + port + "/v1";
                demo.EnvironmentVariables["PSI_AGENT_LLM_BASE_URL"] = baseUrl;
                demo.EnvironmentVariables["PSI_AGENT_LLM_API_KEY"] = "local-offline";
                demo.EnvironmentVariables["PSI_AGENT_LLM_MODEL"] = "qwen2.5-3b-instruct";
                demo.EnvironmentVariables["PSI_AGENT_LLM_LOCAL"] = "1";
                demo.EnvironmentVariables["PSI_LOCAL_LLM_URL"] = baseUrl;
                return process;
            }
            catch
            {
                return null;
            }
        }

        private static void ConfigureBackendEnvironment(ProcessStartInfo env, string root)
        {
            string backends = Path.Combine(root, "runtime", "backends");
            PrependPath(env, Path.Combine(backends, "qin3"));
            PrependPath(env, Path.Combine(backends, "gs"));
            PrependPath(env, Path.Combine(backends, "psi2p"));
            PrependPath(env, Path.Combine(backends, "mpspdz"));
            PrependPath(env, Path.Combine(backends, "volepsi"));
            PrependPath(env, Path.Combine(root, "runtime", "posix", "bin"));

            SetIfFile(env, "PAPER_GS_BIN", Path.Combine(backends, "gs", "gs20.exe"));
            SetIfFile(env, "PAPER_PSI_ALICE_BIN", Path.Combine(backends, "psi2p", "alice.exe"));
            SetIfFile(env, "PSI2P_ALICE_BIN", Path.Combine(backends, "psi2p", "alice.exe"));
            SetIfFile(env, "PSI2P_VOLEPSI_BIN", Path.Combine(backends, "volepsi", "frontend.exe"));
            SetIfFile(env, "VOLEPSI_BIN", Path.Combine(backends, "volepsi", "frontend.exe"));
            SetIfFile(env, "PAPER_PSI_BOB_BIN", Path.Combine(backends, "psi2p", "bob.exe"));
            string mpc = Path.Combine(backends, "mpspdz");
            if (Directory.Exists(mpc))
            {
                env.EnvironmentVariables["PAPER_MP_SPDZ_DIR"] = mpc;
                if (File.Exists(Path.Combine(mpc, "emulate.x")))
                {
                    env.EnvironmentVariables["PAPER_FCOUNT_PROTOCOL"] = "emulate";
                    // The page's one-click run should stay interactive on an
                    // ordinary Windows laptop.  Explicit API parameters can
                    // still request the full paper-scale circuit.
                    env.EnvironmentVariables["PAPER_FCOUNT_DEMO"] = "1";
                }
                else if (File.Exists(Path.Combine(mpc, "semi2k-party.x")))
                    env.EnvironmentVariables["PAPER_FCOUNT_PROTOCOL"] = "semi2k";
            }
            string openssl = Path.Combine(root, "runtime", "openssl", "openssl.exe");
            if (File.Exists(openssl))
                env.EnvironmentVariables["PSI_OPENSSL"] = openssl;
            string opensslConf = Path.Combine(root, "runtime", "openssl", "openssl.cnf");
            if (File.Exists(opensslConf))
                env.EnvironmentVariables["OPENSSL_CONF"] = opensslConf;
        }

        private static void SetIfFile(ProcessStartInfo env, string name, string path)
        {
            if (File.Exists(path))
                env.EnvironmentVariables[name] = path;
        }

        private static void PrependPath(ProcessStartInfo env, string directory)
        {
            if (String.IsNullOrEmpty(directory) || !Directory.Exists(directory))
                return;
            string current = env.EnvironmentVariables.ContainsKey("PATH")
                ? env.EnvironmentVariables["PATH"]
                : (Environment.GetEnvironmentVariable("PATH") ?? "");
            env.EnvironmentVariables["PATH"] = directory + ";" + current;
        }

        private static string FindPython(string root)
        {
            string[] candidates =
            {
                Path.Combine(root, "runtime", "python", "python.exe"),
                Path.Combine(root, "runtime", "python", "python312", "python.exe"),
            };
            foreach (string candidate in candidates)
                if (File.Exists(candidate))
                    return candidate;
            return null;
        }

        private static int FindWebPort()
        {
            for (int port = 8787; port < 8987; port++)
                if (IsPortFree(port))
                    return port;
            return FindFreePort(20000, 30000);
        }

        private static int FindProtocolBase()
        {
            for (int port = 1200; port < 30000; port += 120)
            {
                if (IsPortFree(port + 12) && IsPortFree(port + 13)
                    && IsPortFree(port + 112) && IsPortFree(port + 113))
                    return port;
            }
            throw new InvalidOperationException("未找到可用的 Qin-3 端口组。");
        }

        private static int FindFreePort(int begin, int end)
        {
            for (int port = begin; port < end; port++)
                if (IsPortFree(port))
                    return port;
            throw new InvalidOperationException("未找到可用端口。");
        }

        private static bool IsPortFree(int port)
        {
            var listener = new TcpListener(System.Net.IPAddress.Loopback, port);
            try
            {
                listener.Start();
                return true;
            }
            catch
            {
                return false;
            }
            finally
            {
                try { listener.Stop(); } catch { }
            }
        }

        private static void WaitForServer(string url, int timeoutMs)
        {
            var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            using (var client = new HttpClient { Timeout = TimeSpan.FromSeconds(2) })
            {
                while (DateTime.UtcNow < deadline)
                {
                    try
                    {
                        var response = client.GetAsync(url).GetAwaiter().GetResult();
                        if (response.IsSuccessStatusCode)
                            return;
                    }
                    catch { }
                    Thread.Sleep(250);
                }
            }
            throw new TimeoutException("本地服务在 20 秒内没有就绪。");
        }

        private static bool WaitForOptionalServer(string url, int timeoutMs)
        {
            var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            using (var client = new HttpClient { Timeout = TimeSpan.FromSeconds(2) })
            {
                while (DateTime.UtcNow < deadline)
                {
                    try
                    {
                        var response = client.GetAsync(url).GetAwaiter().GetResult();
                        if (response.IsSuccessStatusCode)
                            return true;
                    }
                    catch { }
                    Thread.Sleep(250);
                }
            }
            return false;
        }

        private static string ReadRunningUrl(string root)
        {
            try
            {
                string path = Path.Combine(root, "state", "runtime.json");
                if (!File.Exists(path))
                    return "";
                string raw = File.ReadAllText(path, Encoding.UTF8);
                int start = raw.IndexOf("\"url\":\"", StringComparison.Ordinal);
                if (start < 0)
                    return "";
                start += 7;
                int end = raw.IndexOf('"', start);
                return end > start ? raw.Substring(start, end - start) : "";
            }
            catch
            {
                return "";
            }
        }

        private static string StableHash(string value)
        {
            using (var sha = SHA256.Create())
            {
                byte[] bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(value.ToLowerInvariant()));
                return BitConverter.ToString(bytes).Replace("-", "").Substring(0, 16);
            }
        }

        private static void Message(string text, bool quiet)
        {
            if (!quiet)
                MessageBox.Show(text, "PSI Demo 离线版",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
}
