#!/usr/bin/env node
// 旁白：文字 → wav，用作業系統內建的語音（不用網路、不用金鑰）。
//   Windows：System.Speech（中文預設挑 zh-TW 的聲音，例如 Microsoft Hanhan）
//   macOS：say；Linux：espeak-ng
// 用法：node tts.mjs --text="要念的字" --out=旁白.wav [--voice=聲音名稱] [--rate=0]（-10～10）
//       node tts.mjs --list   列出可用的聲音
// 內建語音聽得出是機器念的。要好聽的旁白，請使用者自己錄，或用他們有帳號的語音服務產生後放進分鏡的 voice.src。
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const opt = (k, d) => { const a = args.find((x) => x === `--${k}` || x.startsWith(`--${k}=`)); if (!a) return d; return a.includes('=') ? a.slice(a.indexOf('=') + 1) : true; };
const text = opt('text', '');
const out = opt('out');
const rate = Number(opt('rate', 0));
const voice = opt('voice', '');
const hasCJK = /[㐀-鿿]/.test(text);

if (process.platform === 'win32') {
  const ps = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($env:TTS_LIST) { $s.GetInstalledVoices() | % { $_.VoiceInfo.Name + ' | ' + $_.VoiceInfo.Culture }; exit 0 }
$v = $env:TTS_VOICE
if (-not $v) {
  $want = if ($env:TTS_CJK -eq '1') { 'zh-TW','zh-HK','zh-CN' } else { 'en-US','en-GB' }
  foreach ($c in $want) { $hit = $s.GetInstalledVoices() | ? { $_.VoiceInfo.Culture.Name -eq $c } | select -First 1; if ($hit) { $v = $hit.VoiceInfo.Name; break } }
}
if ($v) { $s.SelectVoice($v) }
$s.Rate = [int]$env:TTS_RATE
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(44100, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile($env:TTS_OUT, $fmt)
$s.Speak($env:TTS_TEXT)
$s.Dispose()
`;
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, TTS_LIST: opt('list') ? '1' : '', TTS_TEXT: text, TTS_OUT: out || '', TTS_RATE: String(Math.round(rate)), TTS_VOICE: voice, TTS_CJK: hasCJK ? '1' : '0' },
  });
  if (r.stdout) process.stdout.write(r.stdout);
  process.exit(r.status ?? 1);
} else if (process.platform === 'darwin') {
  if (opt('list')) process.exit(spawnSync('say', ['-v', '?'], { stdio: 'inherit' }).status ?? 1);
  const aiff = out.replace(/\.wav$/i, '') + '.aiff';
  const v = voice || (hasCJK ? 'Meijia' : 'Samantha');
  let r = spawnSync('say', ['-v', v, '-r', String(Math.round(180 + rate * 12)), '-o', aiff, text], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(1);
  r = spawnSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@44100', aiff, out], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
} else {
  if (opt('list')) process.exit(spawnSync('espeak-ng', ['--voices'], { stdio: 'inherit' }).status ?? 1);
  const r = spawnSync('espeak-ng', ['-v', voice || (hasCJK ? 'cmn' : 'en-us'), '-s', String(Math.round(160 + rate * 10)), '-w', out, text], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
