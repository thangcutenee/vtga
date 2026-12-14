#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const API_URL = 'https://api.deepseek.com/chat/completions';
const DEFAULT_MODEL = 'deepseek-chat';
const DEFAULT_OUT = path.join('.tmp', 'ds_out.md');
const BACKUP_DIR = path.join('.tmp', 'backups');
const MANIFEST_PATH = path.join(BACKUP_DIR, 'manifest.json');

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function parseArgs(argv) {
  const args = {
    prompt: '',
    promptFile: '',
    files: [],
    out: DEFAULT_OUT,
    model: DEFAULT_MODEL,
    edit: '',
    write: '',
    restore: '',
    lines: '',
    dryRun: false,
    overwrite: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--prompt' || token === '-p') {
      args.prompt = argv[++i] ?? '';
    } else if (token.startsWith('--prompt=')) {
      args.prompt = token.slice('--prompt='.length);
    } else if (token === '--prompt-file') {
      args.promptFile = argv[++i] ?? '';
    } else if (token.startsWith('--prompt-file=')) {
      args.promptFile = token.slice('--prompt-file='.length);
    } else if (token === '--file' || token === '-f') {
      const val = argv[++i];
      if (val) args.files.push(val);
    } else if (token.startsWith('--file=')) {
      const val = token.slice('--file='.length);
      if (val) args.files.push(val);
    } else if (token === '--out' || token === '-o') {
      args.out = argv[++i] ?? DEFAULT_OUT;
    } else if (token.startsWith('--out=')) {
      args.out = token.slice('--out='.length) || DEFAULT_OUT;
    } else if (token === '--model' || token === '-m') {
      args.model = argv[++i] ?? DEFAULT_MODEL;
    } else if (token.startsWith('--model=')) {
      args.model = token.slice('--model='.length) || DEFAULT_MODEL;
    } else if (token === '--edit' || token === '-e') {
      args.edit = argv[++i] ?? '';
    } else if (token.startsWith('--edit=')) {
      args.edit = token.slice('--edit='.length);
    } else if (token === '--write' || token === '-w') {
      args.write = argv[++i] ?? '';
    } else if (token.startsWith('--write=')) {
      args.write = token.slice('--write='.length);
    } else if (token === '--restore' || token === '-r') {
      args.restore = argv[++i] ?? '';
    } else if (token.startsWith('--restore=')) {
      args.restore = token.slice('--restore='.length);
    } else if (token === '--lines') {
      args.lines = argv[++i] ?? '';
    } else if (token.startsWith('--lines=')) {
      args.lines = token.slice('--lines='.length);
    } else if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--overwrite') {
      args.overwrite = true;
    } else if (token === '--help' || token === '-h') {
      console.log(`Usage:
  1) Đọc / phân tích / nháp:
     node ds.mjs --prompt "<yêu cầu>" [--file <path> ...] [--out .tmp/ds_out.md] [--model deepseek-chat|deepseek-reasoner]

  2) Sửa code trực tiếp (SEARCH/REPLACE + tự động backup):
     node ds.mjs --edit <targetFile> --prompt "<yêu cầu sửa>" [--file <contextFile> ...] [--lines start-end] [--dry-run] [--model ...]

  3) Tạo file code mới:
     node ds.mjs --write <targetFile> --prompt "<yêu cầu tạo>" [--file <contextFile> ...] [--overwrite] [--model ...]

  4) Khôi phục file từ backup gần nhất:
     node ds.mjs --restore <targetFile>

  Mẹo: Có thể dùng --prompt-file <path> thay cho --prompt khi đặc tả dài nhiều dòng.`);
      process.exit(0);
    }
  }
  return args;
}

function readManifest() {
  const absManifest = path.resolve(process.cwd(), MANIFEST_PATH);
  if (!fs.existsSync(absManifest)) return {};
  try {
    return JSON.parse(fs.readFileSync(absManifest, 'utf8')) || {};
  } catch {
    return {};
  }
}

function writeManifest(data) {
  const absManifest = path.resolve(process.cwd(), MANIFEST_PATH);
  fs.mkdirSync(path.dirname(absManifest), { recursive: true });
  fs.writeFileSync(absManifest, JSON.stringify(data, null, 2), 'utf8');
}

function normalizeRelKey(filePath) {
  const abs = path.resolve(process.cwd(), filePath);
  return path.relative(process.cwd(), abs).replace(/\\/g, '/');
}

function backupFile(filePath) {
  const abs = path.resolve(process.cwd(), filePath);
  if (!fs.existsSync(abs)) return null;
  const relKey = normalizeRelKey(filePath);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeName = relKey.replace(/[^a-zA-Z0-9._-]/g, '__');
  const backupRel = path.join(BACKUP_DIR, `${safeName}.${stamp}.bak`);
  const backupAbs = path.resolve(process.cwd(), backupRel);

  fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
  fs.copyFileSync(abs, backupAbs);

  const manifest = readManifest();
  if (!Array.isArray(manifest[relKey])) manifest[relKey] = [];
  manifest[relKey].push({ backupRel: backupRel.replace(/\\/g, '/'), timestamp: stamp });
  // Keep latest 20 backups in manifest per file
  if (manifest[relKey].length > 20) {
    manifest[relKey] = manifest[relKey].slice(-20);
  }
  writeManifest(manifest);
  return backupRel.replace(/\\/g, '/');
}

function restoreBackup(filePath) {
  const relKey = normalizeRelKey(filePath);
  const manifest = readManifest();
  const history = manifest[relKey];
  if (!Array.isArray(history) || history.length === 0) {
    console.error(`Lỗi: Không tìm thấy bản sao lưu nào cho file: ${relKey}`);
    process.exit(1);
  }
  const latest = history[history.length - 1];
  const backupAbs = path.resolve(process.cwd(), latest.backupRel);
  if (!fs.existsSync(backupAbs)) {
    console.error(`Lỗi: File sao lưu không còn tồn tại: ${latest.backupRel}`);
    process.exit(1);
  }
  const targetAbs = path.resolve(process.cwd(), filePath);
  fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
  fs.copyFileSync(backupAbs, targetAbs);
  console.log(`Đã khôi phục ${relKey} từ bản sao lưu ${latest.backupRel} (${latest.timestamp}).`);
}

function parseLineRange(spec, totalLines) {
  if (!spec) return null;
  const m = String(spec).trim().match(/^(\d+)\s*[-:]\s*(\d+)$/);
  if (!m) {
    console.error(`Lỗi: Tham số --lines không hợp lệ ("${spec}"). Dùng dạng: --lines 100-250`);
    process.exit(1);
  }
  const start = Math.max(1, Number(m[1]));
  const end = Math.min(totalLines, Number(m[2]));
  if (start > end) {
    console.error(`Lỗi: Khoảng dòng --lines ${start}-${end} không hợp lệ (file có ${totalLines} dòng).`);
    process.exit(1);
  }
  return { start, end };
}

function parseSearchReplaceBlocks(rawText) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n');
  const blocks = [];
  const regex = /<<<<<<< SEARCH\n([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;
  let match;
  while ((match = regex.exec(normalized)) !== null) {
    blocks.push({ search: match[1], replace: match[2] });
  }
  return blocks;
}

function stripOuterCodeFence(rawText) {
  const text = String(rawText || '').trim();
  const fenceMatch = text.match(/^```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
  if (fenceMatch) return fenceMatch[1];
  return text;
}

function extractWrittenFileContent(rawText) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n');
  const markerMatch = normalized.match(/<<<<<<< FILE\n([\s\S]*?)\n>>>>>>> END_FILE/);
  if (markerMatch) return markerMatch[1];
  return stripOuterCodeFence(normalized).replace(/\n?<\/[a-zA-Z0-9_-]+>\s*$/, '');
}

function applySearchReplaceAtomic(originalContent, blocks) {
  const eol = originalContent.includes('\r\n') ? '\r\n' : '\n';
  let working = originalContent.replace(/\r\n/g, '\n');
  const applied = [];

  for (let i = 0; i < blocks.length; i++) {
    const { search, replace } = blocks[i];
    const firstIdx = working.indexOf(search);
    if (firstIdx === -1) {
      return {
        ok: false,
        error: `Block #${i + 1}: Không tìm thấy đoạn SEARCH khớp chính xác trong file.\n--- SEARCH ---\n${search}\n--------------`,
      };
    }
    const secondIdx = working.indexOf(search, firstIdx + 1);
    if (secondIdx !== -1) {
      return {
        ok: false,
        error: `Block #${i + 1}: Đoạn SEARCH xuất hiện nhiều hơn 1 lần trong file (mơ hồ). Cần ngữ cảnh dài hơn để khớp duy nhất.`,
      };
    }

    const startLine = working.slice(0, firstIdx).split('\n').length;
    const oldLines = search.split('\n').length;
    const newLines = replace.split('\n').length;
    working = working.slice(0, firstIdx) + replace + working.slice(firstIdx + search.length);
    applied.push({
      index: i + 1,
      startLine,
      oldLines,
      newLines,
      search,
      replace,
    });
  }

  const finalContent = eol === '\r\n' ? working.replace(/\n/g, '\r\n') : working;
  return { ok: true, content: finalContent, applied };
}

function readContextFiles(files) {
  const sections = [];
  for (const filePath of files) {
    const resolved = path.resolve(process.cwd(), filePath);
    if (!fs.existsSync(resolved)) {
      console.error(`Lỗi: Không tìm thấy file đầu vào: ${filePath}`);
      process.exit(1);
    }
    const text = fs.readFileSync(resolved, 'utf8');
    sections.push(`--- CONTEXT FILE: ${filePath} ---\n${text}\n--- END CONTEXT FILE: ${filePath} ---`);
  }
  return sections;
}

async function callDeepSeek({ apiKey, model, systemPrompt, userContent }) {
  const messages = [];
  if (systemPrompt) {
    messages.push({ role: 'system', content: systemPrompt });
  }
  messages.push({ role: 'user', content: userContent });

  const response = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, messages }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    console.error(`Lỗi DeepSeek API (HTTP ${response.status}): ${errText}`);
    process.exit(1);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') {
    console.error('Lỗi: Phản hồi từ DeepSeek không hợp lệ:', JSON.stringify(data));
    process.exit(1);
  }
  return { content, usage: data?.usage || null };
}

function writeOutReport(outPathRel, markdown) {
  const outPath = path.resolve(process.cwd(), outPathRel);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, markdown, 'utf8');
}

async function main() {
  loadEnvFile(path.resolve(process.cwd(), '.env'));
  const args = parseArgs(process.argv.slice(2));

  // Mode 4: Restore backup (no API call needed)
  if (args.restore) {
    restoreBackup(args.restore);
    return;
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    console.error('Lỗi: Không tìm thấy DEEPSEEK_API_KEY trong file .env hoặc biến môi trường.');
    process.exit(1);
  }

  let prompt = args.prompt;
  if (args.promptFile) {
    const pAbs = path.resolve(process.cwd(), args.promptFile);
    if (!fs.existsSync(pAbs)) {
      console.error(`Lỗi: Không tìm thấy file prompt: ${args.promptFile}`);
      process.exit(1);
    }
    const filePrompt = fs.readFileSync(pAbs, 'utf8');
    prompt = prompt ? `${prompt}\n\n${filePrompt}` : filePrompt;
  }

  if (!prompt.trim()) {
    console.error('Lỗi: Thiếu tham số --prompt hoặc --prompt-file.');
    process.exit(1);
  }

  if (args.edit && args.write) {
    console.error('Lỗi: Không thể dùng cùng lúc --edit và --write.');
    process.exit(1);
  }

  const contextSections = readContextFiles(args.files);

  // Mode 2: Edit existing file via SEARCH/REPLACE blocks
  if (args.edit) {
    const targetAbs = path.resolve(process.cwd(), args.edit);
    if (!fs.existsSync(targetAbs)) {
      console.error(`Lỗi: Không tìm thấy file cần sửa: ${args.edit}`);
      process.exit(1);
    }
    const originalContent = fs.readFileSync(targetAbs, 'utf8');
    const allLines = originalContent.replace(/\r\n/g, '\n').split('\n');
    const range = parseLineRange(args.lines, allLines.length);
    const displayContent = range
      ? allLines.slice(range.start - 1, range.end).join('\n')
      : originalContent.replace(/\r\n/g, '\n');

    const systemPrompt = [
      'Bạn là kỹ sư lập trình chính xác. Nhiệm vụ của bạn là sửa file theo đúng đặc tả kỹ thuật được giao.',
      'BẮT BUỘC trả về các chỉnh sửa bằng định dạng SEARCH/REPLACE block chính xác như sau (có thể có nhiều block):',
      '',
      '<<<<<<< SEARCH',
      '<đoạn code gốc CHÍNH XÁC từng ký tự và khoảng trắng, đủ ngữ cảnh để duy nhất trong file>',
      '=======',
      '<đoạn code thay thế hoàn chỉnh>',
      '>>>>>>> REPLACE',
      '',
      'Quy tắc bắt buộc:',
      '- KHÔNG dùng số dòng hay dấu `...` bỏ qua dòng trong khối SEARCH.',
      '- Mỗi khối SEARCH phải khớp 100% nguyên văn với file gốc và chỉ xuất hiện đúng 1 lần.',
      '- Không bọc khối SEARCH/REPLACE trong backticks ``` trừ khi bản thân code chứa backticks.',
      '- Giữ nguyên phong cách code, thụt lề và không sửa những phần ngoài yêu cầu.',
    ].join('\n');

    const rangeNote = range ? ` (đang hiển thị dòng ${range.start}-${range.end}/${allLines.length})` : '';
    const userParts = [
      `YÊU CẦU SỬA FILE "${args.edit}":\n${prompt.trim()}`,
      `--- TARGET FILE: ${args.edit}${rangeNote} ---\n${displayContent}\n--- END TARGET FILE ---`,
      ...contextSections,
    ];

    const { content, usage } = await callDeepSeek({
      apiKey,
      model: args.model,
      systemPrompt,
      userContent: userParts.join('\n\n'),
    });

    const blocks = parseSearchReplaceBlocks(content);
    if (blocks.length === 0) {
      writeOutReport(
        args.out,
        `# Lỗi áp dụng sửa đổi cho \`${args.edit}\`\n\nDeepSeek không trả về khối SEARCH/REPLACE hợp lệ.\n\n## Phản hồi thô\n\n${content}\n`
      );
      console.error(`Lỗi: DeepSeek không trả về khối SEARCH/REPLACE hợp lệ. Xem chi tiết tại ${args.out}`);
      process.exit(1);
    }

    const result = applySearchReplaceAtomic(originalContent, blocks);
    if (!result.ok) {
      writeOutReport(
        args.out,
        `# Lỗi áp dụng sửa đổi cho \`${args.edit}\`\n\n${result.error}\n\n## Phản hồi thô từ DeepSeek\n\n${content}\n`
      );
      console.error(`Lỗi áp dụng patch vào ${args.edit}: ${result.error}\nFile gốc KHÔNG bị thay đổi. Xem chi tiết tại ${args.out}`);
      process.exit(1);
    }

    let backupRel = null;
    if (!args.dryRun) {
      backupRel = backupFile(args.edit);
      fs.writeFileSync(targetAbs, result.content, 'utf8');
    }

    const reportLines = [
      `# Kết quả sửa file \`${normalizeRelKey(args.edit)}\`${args.dryRun ? ' (DRY-RUN)' : ''}`,
      '',
      `- **Model:** \`${args.model}\``,
      `- **Số block đã áp dụng:** ${result.applied.length}`,
      ...(backupRel ? [`- **Bản sao lưu gốc:** \`${backupRel}\` (khôi phục bằng \`node ds.mjs --restore "${normalizeRelKey(args.edit)}"\`)`] : []),
      ...(usage ? [`- **Tokens:** prompt=${usage.prompt_tokens}, completion=${usage.completion_tokens}`] : []),
      '',
      '## Chi tiết thay đổi',
      '',
    ];
    for (const item of result.applied) {
      reportLines.push(`### Block #${item.index} (dòng ~${item.startLine}: ${item.oldLines} → ${item.newLines} dòng)`);
      reportLines.push('```diff');
      for (const l of item.search.split('\n')) reportLines.push(`- ${l}`);
      for (const l of item.replace.split('\n')) reportLines.push(`+ ${l}`);
      reportLines.push('```');
      reportLines.push('');
    }
    writeOutReport(args.out, reportLines.join('\n'));
    console.log(
      `${args.dryRun ? '[DRY-RUN] ' : ''}Đã sửa ${normalizeRelKey(args.edit)} (${result.applied.length} block). Báo cáo diff: ${args.out}` +
        (backupRel ? ` | Backup: ${backupRel}` : '')
    );
    return;
  }

  // Mode 3: Write new file
  if (args.write) {
    const targetAbs = path.resolve(process.cwd(), args.write);
    const existed = fs.existsSync(targetAbs);
    if (existed && !args.overwrite) {
      console.error(`Lỗi: File "${args.write}" đã tồn tại. Dùng --edit để sửa hoặc thêm --overwrite nếu muốn ghi đè.`);
      process.exit(1);
    }

    const systemPrompt = [
      'Bạn là kỹ sư lập trình chính xác. Hãy viết toàn bộ nội dung hoàn chỉnh cho file được yêu cầu.',
      'BẮT BUỘC đặt toàn bộ nội dung file giữa đúng 2 dòng đánh dấu sau:',
      '<<<<<<< FILE',
      '<toàn bộ nội dung file>',
      '>>>>>>> END_FILE',
      'Không thêm thẻ XML hay văn bản thừa bên trong 2 dòng đánh dấu.',
    ].join('\n');

    const userParts = [
      `YÊU CẦU TẠO FILE "${args.write}":\n${prompt.trim()}`,
      ...contextSections,
    ];

    const { content, usage } = await callDeepSeek({
      apiKey,
      model: args.model,
      systemPrompt,
      userContent: userParts.join('\n\n'),
    });

    const cleanCode = extractWrittenFileContent(content);
    let backupRel = null;
    if (!args.dryRun) {
      if (existed) {
        backupRel = backupFile(args.write);
      }
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      fs.writeFileSync(targetAbs, cleanCode + (cleanCode.endsWith('\n') ? '' : '\n'), 'utf8');
    }

    const lineCount = cleanCode.split(/\r?\n/).length;
    const report = [
      `# Kết quả tạo file \`${normalizeRelKey(args.write)}\`${args.dryRun ? ' (DRY-RUN)' : ''}`,
      '',
      `- **Model:** \`${args.model}\``,
      `- **Tổng số dòng:** ${lineCount}`,
      ...(backupRel ? [`- **Bản sao lưu gốc:** \`${backupRel}\``] : []),
      ...(usage ? [`- **Tokens:** prompt=${usage.prompt_tokens}, completion=${usage.completion_tokens}`] : []),
      '',
    ].join('\n');
    writeOutReport(args.out, report);
    console.log(
      `${args.dryRun ? '[DRY-RUN] ' : ''}Đã tạo ${normalizeRelKey(args.write)} (${lineCount} dòng). Báo cáo: ${args.out}`
    );
    return;
  }

  // Mode 1: Research / summary / drafting -> write to .tmp/ds_out.md
  const userParts = [prompt.trim(), ...contextSections];
  const { content } = await callDeepSeek({
    apiKey,
    model: args.model,
    systemPrompt: '',
    userContent: userParts.join('\n\n'),
  });

  writeOutReport(args.out, content);
  console.log(`Đã lưu kết quả DeepSeek vào: ${args.out}`);
}

main().catch((err) => {
  console.error('Lỗi khi chạy ds.mjs:', err?.message || err);
  process.exit(1);
});
