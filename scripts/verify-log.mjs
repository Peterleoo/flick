#!/usr/bin/env node
/**
 * Flick 动作日志防篡改哈希链离线校验工具。
 * 用法：node scripts/verify-log.mjs [日志路径] [--json]
 * 默认日志路径为 daemon/actions.jsonl；校验通过返回退出码 0，失败返回 1。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyLogFile } from '../daemon/src/safety.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_LOG_FILE = path.resolve(__dirname, '../daemon/actions.jsonl');

function printUsage(stream = process.stdout) {
  stream.write(
    [
      '用法: node scripts/verify-log.mjs [日志路径] [--json]',
      '',
      '选项:',
      '  --json       以 JSON 格式输出校验结果（与 GET /v1/log/verify 字段一致）',
      '  -h, --help   显示帮助信息',
      '',
      `默认日志路径: ${DEFAULT_LOG_FILE}`,
    ].join('\n') + '\n'
  );
}

function formatLegacySegments(segments) {
  return segments
    .map((seg) =>
      seg.startLine === seg.endLine
        ? `第 ${seg.startLine} 行（${seg.count} 条）`
        : `第 ${seg.startLine}-${seg.endLine} 行（${seg.count} 条）`
    )
    .join(', ');
}

function main(argv = process.argv.slice(2)) {
  let jsonOutput = false;
  let logPath = null;

  for (const arg of argv) {
    if (arg === '-h' || arg === '--help') {
      printUsage(process.stdout);
      return 0;
    }
    if (arg === '--json') {
      jsonOutput = true;
      continue;
    }
    if (arg.startsWith('-')) {
      process.stderr.write(`未知参数: ${arg}\n`);
      printUsage(process.stderr);
      return 2;
    }
    if (logPath === null) {
      logPath = arg;
    } else {
      process.stderr.write(`多余参数: ${arg}\n`);
      printUsage(process.stderr);
      return 2;
    }
  }

  const targetPath = path.resolve(logPath ?? DEFAULT_LOG_FILE);
  const result = verifyLogFile(targetPath);

  if (jsonOutput) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return result.valid ? 0 : 1;
  }

  process.stdout.write(`日志文件: ${result.logFile}\n`);
  process.stdout.write(
    `总条数: ${result.total}（哈希链: ${result.hashedEntries}，旧版 legacy: ${result.legacyEntries}）\n`
  );
  if (result.legacySegments.length > 0) {
    process.stdout.write(
      `Legacy 段（无哈希旧日志，兼容放行）: ${formatLegacySegments(result.legacySegments)}\n`
    );
  }
  if (result.valid) {
    process.stdout.write('校验结果: 通过\n');
    if (result.headHash) {
      process.stdout.write(`链头哈希: ${result.headHash}\n`);
    }
    return 0;
  }

  if (result.firstTamperedLine !== null) {
    process.stdout.write(
      `校验结果: 失败（首个篡改行号: 第 ${result.firstTamperedLine} 行，原因: ${result.error}）\n`
    );
  } else {
    process.stdout.write(`校验结果: 失败（原因: ${result.error}）\n`);
  }
  return 1;
}

process.exitCode = main();
