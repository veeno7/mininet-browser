// Windows' own OCR engine (Windows.Media.Ocr) — free, offline, no API key. Used by the read_screen tool.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');

// One PowerShell process stays running and reads image paths line by line, so only the first read pays for
// starting PowerShell and loading the OCR engine (~10 s); later reads take about a second.
const WORKER = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
function Await($op, [Type]$type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if ($null -eq $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')) }
[Console]::Out.WriteLine('@@READY@@'); [Console]::Out.Flush()
while ($true) {
  $Path = [Console]::In.ReadLine(); if ($null -eq $Path) { break }
  try {
    if ($null -eq $engine) { throw 'No OCR language is installed in Windows (Settings > Time & language > Language: add English).' }
    $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
    $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = foreach ($l in $result.Lines) { [pscustomobject]@{ t = $l.Text; w = @(foreach ($w in $l.Words) { $r = $w.BoundingRect; [pscustomobject]@{ t = $w.Text; x = [math]::Round($r.X); y = [math]::Round($r.Y); w = [math]::Round($r.Width); h = [math]::Round($r.Height) } }) } }
    $stream.Dispose(); $bitmap.Dispose()
    $json = @{ lines = @($lines); lang = $engine.RecognizerLanguage.LanguageTag } | ConvertTo-Json -Depth 6 -Compress
  } catch { $json = @{ error = [string]$_.Exception.Message } | ConvertTo-Json -Compress }
  [Console]::Out.WriteLine('@@OCR@@' + $json); [Console]::Out.Flush()
}
`;

let runner = null;   // tests can swap in a stand-in
function setRunner(fn) { runner = fn; }

let worker = null, idleT = null;
function startWorker() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mn-ocr-'));
  const ps = path.join(dir, 'ocr-worker.ps1'); fs.writeFileSync(ps, '﻿' + WORKER);
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps], { windowsHide: true });
  const w = { p, dir, queue: [], buf: '', ready: null, err: '' };
  w.ready = new Promise((ok, fail) => { w.readyOk = ok; w.readyFail = fail; });
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', d => {
    w.buf += d; let i;
    while ((i = w.buf.indexOf('\n')) >= 0) {
      const line = w.buf.slice(0, i).replace(/\r$/, '').replace(/^﻿/, ''); w.buf = w.buf.slice(i + 1);
      if (line.startsWith('@@READY@@')) w.readyOk();
      else if (line.startsWith('@@OCR@@')) { const job = w.queue.shift(); if (job) { try { const j = JSON.parse(line.slice(7)); j.error ? job.fail(new Error(String(j.error))) : job.ok(j); } catch (e) { job.fail(e); } } }
    }
  });
  p.stderr.on('data', d => { w.err = (w.err + d).slice(-2000); });
  const dead = e => { if (worker === w) worker = null; w.readyFail(e); for (const j of w.queue.splice(0)) j.fail(e); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
  p.on('error', dead);
  p.on('close', () => dead(new Error('Windows OCR stopped' + (w.err ? ': ' + w.err.trim().split('\n').slice(-2).join(' ').slice(0, 300) : ''))));
  return w;
}
// start the OCR engine ahead of time (an AI connected) so the first read is quick
function warm() { if (runner || process.platform !== 'win32') return; if (!worker) { worker = startWorker(); worker.ready.catch(() => {}); } clearTimeout(idleT); idleT = setTimeout(stopWorker, 30 * 60000); }
function stopWorker() { if (worker) { try { worker.p.stdin.end(); worker.p.kill(); } catch {} worker = null; } }

async function ocrPng(png) {
  if (runner) return runner(png);
  if (process.platform !== 'win32') throw new Error('read_screen uses Windows\' built-in OCR, so it only works when MiniNet runs on Windows.');
  if (!worker) worker = startWorker();
  const w = worker;
  await Promise.race([w.ready, new Promise((_, fail) => setTimeout(() => fail(new Error('Windows OCR did not start')), 60000))]);
  const img = path.join(w.dir, 'shot-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.png'); fs.writeFileSync(img, png);
  clearTimeout(idleT); idleT = setTimeout(stopWorker, 30 * 60000);   // free the memory after 30 quiet minutes
  try {
    return await new Promise((ok, fail) => {
      const t = setTimeout(() => { fail(new Error('OCR took too long')); stopWorker(); }, 45000);
      w.queue.push({ ok: v => { clearTimeout(t); ok(v); }, fail: e => { clearTimeout(t); fail(e); } });
      w.p.stdin.write(img + '\n');
    });
  } finally { try { fs.unlinkSync(img); } catch {} }
}
process.on('exit', stopWorker);
module.exports = { ocrPng, setRunner, stopWorker, warm, WORKER };
