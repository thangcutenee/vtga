import { spawn } from 'node:child_process';
import readline from 'node:readline';
import sharp from 'sharp';
import { MAX_IMAGE_JOBS } from '../config.js';

const PS_OCR_LOOP = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
function Await($t, $r) { $m = $asTask.MakeGenericMethod($r); $nt = $m.Invoke($null, @($t)); $nt.Wait(-1) | Out-Null; return $nt.Result }
$eng = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.Encoding]::UTF8, $false, 65536)
while ($true) {
    $line = $reader.ReadLine()
    if ($null -eq $line -or $line -eq 'EXIT') { break }
    $line = $line.Trim()
    if ($line -ne '') {
        $s = $null
        $b = $null
        $dw = $null
        try {
            if ($line.StartsWith('B64:')) {
                $bytes = [Convert]::FromBase64String($line.Substring(4))
                $s = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
                $dw = New-Object Windows.Storage.Streams.DataWriter($s)
                $dw.WriteBytes($bytes)
                $null = Await ($dw.StoreAsync()) ([uint32])
                $null = $dw.DetachStream()
                $dw.Dispose()
                $dw = $null
                $s.Seek(0)
            } elseif (Test-Path -LiteralPath $line) {
                $f = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($line)) ([Windows.Storage.StorageFile])
                $s = Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
            }
            if ($null -ne $s) {
                $d = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])
                $b = Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
                $res = Await ($eng.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult])
                foreach ($ln in $res.Lines) {
                    foreach ($w in $ln.Words) {
                        [Console]::Out.WriteLine("$($w.BoundingRect.X)|$($w.BoundingRect.Width)|$($w.Text)")
                    }
                }
            }
        } catch {}
        finally {
            if ($null -ne $dw) { try { $dw.Dispose() } catch {} }
            if ($null -ne $b) { try { $b.Dispose() } catch {} }
            if ($null -ne $s) { try { $s.Dispose() } catch {} }
        }
    }
    [Console]::Out.WriteLine('<<<EOF>>>')
    [Console]::Out.Flush()
}
`;

export class WinOcrWorker {
  constructor(timeoutMs = 15_000) {
    this.timeoutMs = timeoutMs;
    this._proc = null;
    this._rl = null;
    this._pending = null;
    this._queue = Promise.resolve();
    this._closed = false;
  }

  get pid() {
    return this._proc ? this._proc.pid : null;
  }

  _start() {
    if (this._proc && this._proc.exitCode === null && !this._proc.killed) {
      return;
    }
    this._proc = spawn(
      'powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', PS_OCR_LOOP],
      {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      }
    );

    this._rl = readline.createInterface({ input: this._proc.stdout });
    this._rl.on('line', (line) => {
      if (!this._pending) return;
      const s = line.trim();
      if (s === '<<<EOF>>>') {
        const p = this._pending;
        this._pending = null;
        clearTimeout(p.timer);
        p.resolve(p.lines);
      } else if (s) {
        this._pending.lines.push(s);
      }
    });

    const onExit = () => {
      if (this._pending) {
        const p = this._pending;
        this._pending = null;
        clearTimeout(p.timer);
        p.reject(new Error('OCR worker exited unexpectedly'));
      }
      this._proc = null;
      if (this._rl) {
        this._rl.close();
        this._rl = null;
      }
    };

    this._proc.on('exit', onExit);
    this._proc.on('error', onExit);
  }

  _runOnce(payloadLine) {
    return new Promise((resolve, reject) => {
      try {
        this._start();
        const lines = [];
        const timer = setTimeout(() => {
          if (this._pending) {
            this._pending = null;
            this._killProc();
            reject(new Error(`OCR worker timeout after ${this.timeoutMs}ms`));
          }
        }, this.timeoutMs);
        timer.unref();

        this._pending = { lines, resolve, reject, timer };
        this._proc.stdin.write(String(payloadLine) + '\n', 'utf8');
      } catch (err) {
        reject(err);
      }
    });
  }

  recognizeWords(payloadLine) {
    const task = async () => {
      if (this._closed) return [];
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const lines = await this._runOnce(payloadLine);
          const words = [];
          for (const ln of lines) {
            const i1 = ln.indexOf('|');
            if (i1 === -1) continue;
            const i2 = ln.indexOf('|', i1 + 1);
            if (i2 === -1) continue;
            const x = Number.parseFloat(ln.slice(0, i1));
            const w = Number.parseFloat(ln.slice(i1 + 1, i2));
            const text = ln.slice(i2 + 1).trim();
            if (Number.isFinite(x) && Number.isFinite(w)) {
              words.push([x, w, text]);
            }
          }
          return words;
        } catch {
          this._killProc();
        }
      }
      return [];
    };

    const next = this._queue.then(task, task);
    this._queue = next.catch(() => {});
    return next;
  }

  _killProc() {
    if (this._rl) {
      try {
        this._rl.close();
      } catch {
        // ignore
      }
      this._rl = null;
    }
    if (this._proc) {
      const p = this._proc;
      this._proc = null;
      try {
        p.stdin?.end('EXIT\n');
      } catch {
        // ignore
      }
      try {
        p.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  close() {
    this._closed = true;
    if (this._pending) {
      const p = this._pending;
      this._pending = null;
      clearTimeout(p.timer);
      p.reject(new Error('OCR worker closed'));
    }
    this._killProc();
  }
}

export class WinOcrPool {
  constructor(maxWorkers = 3, timeoutMs = 15_000) {
    this._max = Math.max(1, maxWorkers);
    this._timeoutMs = timeoutMs;
    this._idle = [];
    this._all = [];
    this._waiters = [];
    this._closed = false;
  }

  get activePids() {
    return this._all.map((w) => w.pid).filter(Boolean);
  }

  async _acquire() {
    if (this._idle.length > 0) {
      return this._idle.pop();
    }
    if (this._all.length < this._max) {
      const w = new WinOcrWorker(this._timeoutMs);
      this._all.push(w);
      return w;
    }
    return new Promise((resolve) => this._waiters.push(resolve));
  }

  _release(w) {
    if (this._closed) {
      w.close();
      return;
    }
    const waiter = this._waiters.shift();
    if (waiter) {
      waiter(w);
    } else {
      this._idle.push(w);
    }
  }

  async recognizeWordsFromFile(imgPath) {
    if (this._closed) return [];
    const w = await this._acquire();
    try {
      return await w.recognizeWords(imgPath);
    } finally {
      this._release(w);
    }
  }

  async recognizeWordsFromPngBuffer(pngBuffer) {
    if (this._closed || !pngBuffer || pngBuffer.byteLength === 0) return [];
    const buf = Buffer.isBuffer(pngBuffer)
      ? pngBuffer
      : pngBuffer instanceof Uint8Array
        ? Buffer.from(pngBuffer.buffer, pngBuffer.byteOffset, pngBuffer.byteLength)
        : Buffer.from(pngBuffer);
    const payload = 'B64:' + buf.toString('base64');
    const w = await this._acquire();
    try {
      return await w.recognizeWords(payload);
    } finally {
      this._release(w);
    }
  }

  close() {
    this._closed = true;
    for (const w of this._all) {
      w.close();
    }
    this._all = [];
    this._idle = [];
    this._waiters = [];
  }
}

export const defaultOcrPool = new WinOcrPool(3);

/**
 * Port of Python run_windows_ocr_words(pil_rgb) -> list of [x, w, text].
 * Fast lossless PNG encode (level 1, no adaptive filtering) + zero-disk in-memory WinRT stream.
 */
export async function runWindowsOcrWords(pilImg, pool = defaultOcrPool) {
  const rgb = pilImg.mode === 'RGB' ? pilImg : pilImg.convert('RGB');
  const pngBuf = await sharp(
    Buffer.from(rgb.data.buffer, rgb.data.byteOffset, rgb.data.byteLength),
    {
      raw: { width: rgb.width, height: rgb.height, channels: 3 },
      limitInputPixels: false,
    }
  )
    .png({ compressionLevel: 1, adaptiveFiltering: false })
    .toBuffer();
  return pool.recognizeWordsFromPngBuffer(pngBuf);
}

/**
 * Port of Python run_windows_ocr_on_pil(pil_rgb) -> joined text string.
 */
export async function runWindowsOcrOnPil(pilImg, pool = defaultOcrPool) {
  const words = await runWindowsOcrWords(pilImg, pool);
  return words.map((w) => w[2]).join(' ').trim();
}
