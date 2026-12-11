import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Invoke the OS native folder picker dialog on the local machine.
 * Uses a TopMost hidden WinForms owner on Windows so the dialog never opens behind the browser.
 */
export async function pickLocalFolder(title = "选择轨迹或笔记文件夹"): Promise<string | null> {
  if (process.platform === "win32") {
    const safeTitle = title.replace(/'/g, "''");
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$owner = New-Object System.Windows.Forms.Form;",
      "$owner.TopMost = $true;",
      "$owner.StartPosition = 'CenterScreen';",
      "$owner.Opacity = 0;",
      "$owner.ShowInTaskbar = $false;",
      "$owner.Show();",
      "$owner.Activate();",
      "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog;",
      `$dlg.Description = '${safeTitle}';`,
      "$dlg.UseDescriptionForTitle = $true;",
      "$dlg.ShowNewFolderButton = $false;",
      "$res = $dlg.ShowDialog($owner);",
      "$owner.Close();",
      "$owner.Dispose();",
      "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $dlg.SelectedPath }",
    ].join(" ");

    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", ps],
      { timeout: 120_000, windowsHide: true },
    );
    const chosen = stdout.trim();
    return chosen || null;
  }

  if (process.platform === "darwin") {
    try {
      const safeTitle = title.replace(/"/g, '\\"');
      const { stdout } = await execFileAsync(
        "osascript",
        ["-e", `POSIX path of (choose folder with prompt "${safeTitle}")`],
        { timeout: 120_000 },
      );
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  throw new Error("Native folder picker is supported on Windows and macOS.");
}

/**
 * Invoke the OS native multi-file picker dialog on the local machine.
 */
export async function pickLocalFiles(title = "选择轨迹或文档文件"): Promise<string[]> {
  if (process.platform === "win32") {
    const safeTitle = title.replace(/'/g, "''");
    const ps = [
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$owner = New-Object System.Windows.Forms.Form;",
      "$owner.TopMost = $true;",
      "$owner.StartPosition = 'CenterScreen';",
      "$owner.Opacity = 0;",
      "$owner.ShowInTaskbar = $false;",
      "$owner.Show();",
      "$owner.Activate();",
      "$dlg = New-Object System.Windows.Forms.OpenFileDialog;",
      `$dlg.Title = '${safeTitle}';`,
      "$dlg.Multiselect = $true;",
      "$dlg.Filter = 'Supported (*.md;*.markdown;*.txt;*.docx;*.pdf;*.jsonl;*.zst;*.sqlite;*.db)|*.md;*.markdown;*.txt;*.docx;*.pdf;*.jsonl;*.zst;*.sqlite;*.db|All files (*.*)|*.*';",
      "$res = $dlg.ShowDialog($owner);",
      "$owner.Close();",
      "$owner.Dispose();",
      "if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $dlg.FileNames | ForEach-Object { Write-Output $_ } }",
    ].join(" ");

    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", ps],
      { timeout: 120_000, windowsHide: true },
    );
    return stdout
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  if (process.platform === "darwin") {
    try {
      const safeTitle = title.replace(/"/g, '\\"');
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-e",
          `set chosen to choose file with prompt "${safeTitle}" with multiple selections allowed`,
          "-e",
          `set out to ""`,
          "-e",
          `repeat with f in chosen`,
          "-e",
          `set out to out & POSIX path of f & linefeed`,
          "-e",
          `end repeat`,
          "-e",
          `return out`,
        ],
        { timeout: 120_000 },
      );
      return stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  }

  throw new Error("Native file picker is supported on Windows and macOS.");
}
