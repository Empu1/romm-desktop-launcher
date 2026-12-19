const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const IMMEDIATE_EXIT_MS = 1500;
const MAX_STDERR_CHARS = 1024;
const DOLPHIN_CFG_OVERRIDES = {
  video_scale_integer: 'false',
  aspect_ratio_index: '22',
};

function ensureDolphinConfig(retroarchPath) {
  try {
    const cfgPath = path.join(
      path.dirname(retroarchPath),
      'config',
      'dolphin-emu',
      'dolphin-emu.cfg'
    );
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });

    if (!fs.existsSync(cfgPath)) {
      const initial = Object.entries(DOLPHIN_CFG_OVERRIDES)
        .map(([k, v]) => `${k} = "${v}"`)
        .join('\n') + '\n';
      fs.writeFileSync(cfgPath, initial, 'utf8');
      return;
    }

    const content = fs.readFileSync(cfgPath, 'utf8');
    const eol = content.includes('\r\n') ? '\r\n' : '\n';
    let updated = content;
    let changed = false;

    for (const [key, value] of Object.entries(DOLPHIN_CFG_OVERRIDES)) {
      const targetLine = `${key} = "${value}"`;
      const regex = new RegExp(`^\\s*${key}\\s*=.*$`, 'm');
      if (regex.test(updated)) {
        const next = updated.replace(regex, targetLine);
        if (next !== updated) {
          updated = next;
          changed = true;
        }
      } else {
        const prefix = updated.length > 0 && !updated.endsWith('\n') ? eol : '';
        updated += `${prefix}${targetLine}${eol}`;
        changed = true;
      }
    }

    if (changed) {
      fs.writeFileSync(cfgPath, updated, 'utf8');
    }
  } catch (err) {
    console.warn(`Failed to ensure Dolphin config: ${err.message}`);
  }
}

function focusProcessWindow(pid) {
  if (!pid) return;

  const psScript = `
    try {
      Add-Type -TypeDefinition '
        using System;
        using System.Runtime.InteropServices;
        public class Win32Window {
          [DllImport("user32.dll")]
          public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
          [DllImport("user32.dll")]
          public static extern bool IsIconic(IntPtr hWnd);
          [DllImport("user32.dll")]
          public static extern bool IsZoomed(IntPtr hWnd);
          [DllImport("user32.dll")]
          public static extern bool SetForegroundWindow(IntPtr hWnd);
          [DllImport("user32.dll")]
          public static extern bool BringWindowToTop(IntPtr hWnd);
          [DllImport("user32.dll")]
          public static extern IntPtr GetForegroundWindow();
          [DllImport("user32.dll")]
          public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
          [DllImport("user32.dll")]
          public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
          [DllImport("user32.dll")]
          public static extern bool AllowSetForegroundWindow(int dwProcessId);
          [DllImport("user32.dll")]
          public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
          [DllImport("kernel32.dll")]
          public static extern uint GetCurrentThreadId();
        }
      '
      [Win32Window]::AllowSetForegroundWindow(${pid}) | Out-Null

      $h = [IntPtr]::Zero
      for ($i = 0; $i -lt 50; $i++) {
        $p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue
        if (-not $p -or $p.HasExited) { return }
        if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
          $h = $p.MainWindowHandle
          break
        }
        Start-Sleep -Milliseconds 100
      }
      if ($h -eq [IntPtr]::Zero) { return }

      if ([Win32Window]::IsIconic($h)) {
        [Win32Window]::ShowWindow($h, 9) | Out-Null
      }
      if (-not [Win32Window]::IsZoomed($h)) {
        [Win32Window]::ShowWindow($h, 3) | Out-Null
      }

      for ($attempt = 0; $attempt -lt 5; $attempt++) {
        if ([Win32Window]::GetForegroundWindow() -eq $h) { break }

        $fgWnd = [Win32Window]::GetForegroundWindow()
        [uint32]$fgPid = 0
        $fgTid = if ($fgWnd -ne [IntPtr]::Zero) {
          [Win32Window]::GetWindowThreadProcessId($fgWnd, [ref]$fgPid)
        } else {
          0
        }
        $curTid = [Win32Window]::GetCurrentThreadId()
        $attached = $false
        try {
          if ($fgTid -ne 0 -and $fgTid -ne $curTid) {
            $attached = [Win32Window]::AttachThreadInput($curTid, $fgTid, $true)
          }
          [Win32Window]::BringWindowToTop($h) | Out-Null
          [Win32Window]::SetForegroundWindow($h) | Out-Null
        } finally {
          if ($attached) {
            [Win32Window]::AttachThreadInput($curTid, $fgTid, $false) | Out-Null
          }
        }

        if ([Win32Window]::GetForegroundWindow() -eq $h) { break }

        [Win32Window]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
        [Win32Window]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
        [Win32Window]::SetForegroundWindow($h) | Out-Null

        if ([Win32Window]::GetForegroundWindow() -eq $h) { break }
        Start-Sleep -Milliseconds 150
      }
    } catch {}
  `;

  try {
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const helper = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { stdio: 'ignore', windowsHide: true }
    );
    helper.on('error', () => {});
    helper.unref();
  } catch {}
}

function launchRetroArch(romPath, coreName) {
  return new Promise((resolve, reject) => {
    const retroarch = process.env.RETROARCH_PATH;
    const coresDir = process.env.CORES_PATH;

    if (!retroarch || !fs.existsSync(retroarch)) {
      reject(new Error(`RetroArch not found: ${retroarch}`));
      return;
    }
    if (!coresDir || !coreName) {
      reject(new Error(`Invalid core configuration: ${coreName}`));
      return;
    }

    const corePath = path.join(coresDir, coreName);
    if (!fs.existsSync(corePath)) {
      reject(new Error(`Core not found: ${corePath}`));
      return;
    }
    if (!romPath || !fs.existsSync(romPath)) {
      reject(new Error(`ROM not found: ${romPath}`));
      return;
    }

    console.log('Launching:', coreName, '->', romPath);

    if (path.basename(coreName).toLowerCase() === 'dolphin_libretro.dll') {
      ensureDolphinConfig(retroarch);
    }

    const startedAt = Date.now();
    let settled = false;
    let stderrTail = '';

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    let child;
    try {
      child = spawn(retroarch, ['-L', corePath, romPath], {
        cwd: path.dirname(retroarch),
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: false,
      });
    } catch (err) {
      finishReject(new Error(`Failed to launch RetroArch: ${err.message}`));
      return;
    }

    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-MAX_STDERR_CHARS);
      });
    }

    child.once('spawn', () => {
      focusProcessWindow(child.pid);
    });

    child.once('error', (err) => {
      finishReject(new Error(`Failed to launch RetroArch: ${err.message}`));
    });

    child.once('close', (code, signal) => {
      const elapsed = Date.now() - startedAt;
      console.log(
        `RetroArch closed (exit code ${code}${signal ? `, signal ${signal}` : ''}).`
      );

      const details = stderrTail.trim();
      const suffix = details ? `: ${details}` : '';

      if (code !== 0 || signal) {
        const reason = signal ? `signal ${signal}` : `code ${code}`;
        finishReject(new Error(`RetroArch exited with ${reason}${suffix}`));
        return;
      }

      if (elapsed < IMMEDIATE_EXIT_MS) {
        finishReject(
          new Error(`RetroArch exited immediately after launch (exit code 0)${suffix}`)
        );
        return;
      }

      finishResolve();
    });
  });
}

module.exports = { launchRetroArch };