import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeMessage, PROTOCOL_VERSION } from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS as ALL_MIGRATIONS } from '../src/db/migrations/index';
import { BackupManager } from '../src/m10/backup';
import {
  buildCjkFtsQuery,
  runQualificationBenchmark,
  segmentCjkForFts,
} from '../src/m10/benchmark';
import { QualificationService } from '../src/m10/service';
import { EnginePipeServer } from '../src/pipe-server';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sendPipeM10(pipeName: string, type: string, payload: unknown, id: string) {
  return new Promise<ReturnType<typeof decodeMessage>>((resolve, reject) => {
    const sock = createConnection(pipeName);
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`timeout for ${type}`));
    }, 5_000);
    sock.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        const line = buf.slice(0, nl).trim();
        sock.end();
        resolve(decodeMessage(line));
      }
    });
    sock.once('connect', () => {
      sock.write(`${JSON.stringify({ v: PROTOCOL_VERSION, id, type, payload })}\n`);
    });
  });
}

describe('M10 Qualification: backup/restore, signed updates, CJK/stream benchmarks', () => {
  test('enforces disk-full fail closed, SHA-256 tamper rejection, downgrade block & verified restore', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ura-m10-bk-'));
    temps.push(dir);
    const dbPath = join(dir, 'profile.db');
    const backupDir = join(dir, 'backups');

    const db = new Database(dbPath, { strict: true });
    try {
      runMigrations(db, ALL_MIGRATIONS);
      db.run("INSERT INTO profile_meta (meta_key, meta_value) VALUES ('m10_probe', 'intact')");
    } finally {
      db.close();
    }

    // Disk-full fails closed before creating any partial backup.
    const fullMgr = new BackupManager({
      dbPath,
      schemaVersion: 11,
      checkFreeBytes: () => 128,
      now: () => 1_000,
    });
    const fullRes = fullMgr.createBackup({ backupId: 'bk-full', targetDir: backupDir });
    expect(fullRes.allowed).toBe(false);
    expect(fullRes.blocker).toBe('disk_full');

    // Valid backup creates verified snapshot + manifest.
    const mgr = new BackupManager({
      dbPath,
      schemaVersion: 11,
      checkFreeBytes: () => 10_000_000,
      now: () => 2_000,
    });
    const okRes = mgr.createBackup({ backupId: 'bk-v11', targetDir: backupDir });
    expect(okRes.allowed).toBe(true);
    expect(okRes.backup?.verified).toBe(true);
    expect(mgr.listBackups()).toHaveLength(1);

    // Older schema cannot downgrade a newer schema in place.
    const downgradeRes = mgr.restoreBackup({
      backupId: 'bk-v11',
      targetDbPath: join(dir, 'newer.db'),
      currentSchemaVersion: 12,
      allowCleanTarget: false,
    });
    expect(downgradeRes.allowed).toBe(false);
    expect(downgradeRes.blocker).toBe('incompatible_downgrade_blocked');

    // Clean target restore succeeds and preserves committed data.
    const restoredPath = join(dir, 'restored', 'profile.db');
    const restoreOk = mgr.restoreBackup({
      backupId: 'bk-v11',
      targetDbPath: restoredPath,
      currentSchemaVersion: 12,
      allowCleanTarget: true,
    });
    expect(restoreOk.allowed).toBe(true);
    const restoredDb = new Database(restoredPath, { readonly: true });
    let row: { meta_value: string } | null = null;
    try {
      row = restoredDb
        .query<{ meta_value: string }, []>(
          "SELECT meta_value FROM profile_meta WHERE meta_key = 'm10_probe'",
        )
        .get();
    } finally {
      restoredDb.close();
    }
    expect(row?.meta_value).toBe('intact');

    // Tampered backup is rejected by SHA-256 check before overwriting target.
    if (okRes.backup) {
      const orig = readFileSync(okRes.backup.filePath);
      orig[orig.length - 1] = (orig[orig.length - 1] ?? 0) ^ 0xff;
      writeFileSync(okRes.backup.filePath, orig);
    }
    const tampered = mgr.restoreBackup({
      backupId: 'bk-v11',
      targetDbPath: join(dir, 'tampered.db'),
      currentSchemaVersion: 11,
      allowCleanTarget: false,
    });
    expect(tampered.allowed).toBe(false);
    expect(tampered.blocker).toBe('backup_digest_mismatch');

    const missing = mgr.restoreBackup({
      backupId: 'missing-id',
      targetDbPath: join(dir, 'missing.db'),
      currentSchemaVersion: 11,
      allowCleanTarget: true,
    });
    expect(missing.blocker).toBe('backup_not_found');
    // Backs up and restores whole databases, which took over 20 s on a busy Windows CI disk.
  }, 60_000);

  test('runs reproducible FTS5/CJK/6-stream benchmarks and routes M10 over EnginePipeServer', async () => {
    expect(segmentCjkForFts('plain')).toBe('plain');
    expect(buildCjkFtsQuery('')).toBe('""');
    expect(buildCjkFtsQuery('alpha')).toBe('"alpha"');

    const bench = runQualificationBenchmark({
      benchmarkId: 'bench-unit-1',
      corpusDocs: 300,
      streamCount: 6,
      tokensPerStream: 100,
    });
    expect(bench.cjkChineseHits).toBeGreaterThan(0);
    expect(bench.cjkJapaneseHits).toBeGreaterThan(0);
    expect(bench.ipcBytes).toBeGreaterThan(0);
    expect(bench.queuePeak).toBeGreaterThan(0);

    const dir = mkdtempSync(join(tmpdir(), 'ura-m10-pipe-'));
    temps.push(dir);
    const dbPath = join(dir, 'profile.db');
    const db = new Database(dbPath, { strict: true });
    runMigrations(db, ALL_MIGRATIONS);
    db.close();

    const backupDir = join(dir, 'backups');
    mkdirSync(backupDir, { recursive: true });
    const qualification = new QualificationService({
      dbPath,
      schemaVersion: 11,
      now: () => 9_000,
    });
    const pipeName = `\\\\.\\pipe\\usagii-m10-test-${process.pid}-${Date.now()}`;
    const server = new EnginePipeServer({ pipeName, qualification });
    await server.listen();

    try {
      const bk = await sendPipeM10(
        pipeName,
        'backup.create',
        { backupId: 'bk-pipe-1', targetDir: backupDir },
        'q-bk',
      );
      expect(bk.type).toBe('backup.create.result');

      const bm = await sendPipeM10(
        pipeName,
        'benchmark.run',
        { benchmarkId: 'bench-pipe-1', corpusDocs: 200, streamCount: 6, tokensPerStream: 50 },
        'q-bm',
      );
      expect(bm.type).toBe('benchmark.result');

      const status = await sendPipeM10(pipeName, 'qualification.status', {}, 'q-st');
      expect(status.type).toBe('qualification.status.result');
      if (status.type === 'qualification.status.result') {
        expect(status.payload.backups).toHaveLength(1);
        expect(status.payload.latestBenchmark?.benchmarkId).toBe('bench-pipe-1');
        expect(status.payload.schemaVersion).toBe(11);
      }
    } finally {
      await server.close();
    }
  });
});
