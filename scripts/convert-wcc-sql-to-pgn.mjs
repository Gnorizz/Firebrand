/**
 * Deterministic SQL-to-PGN converter for `jessupthefish/chess-game-db` (`schema_mysql.sql`, MIT License).
 *
 * Preserves exact Player names, Event names, City/Site, ECO codes, Opening names,
 * Results, Rounds, and move sequences without inventing missing TimeControl headers
 * or fake ratings (also converts placeholder `YYYY-01-01` MySQL DATE values to honest
 * PGN year-only `YYYY.??.??`).
 */
import fs from 'node:fs';
import path from 'node:path';

function parseSqlTuples(valuesBlock) {
  const rows = [];
  let i = 0;
  const n = valuesBlock.length;
  while (i < n) {
    while (i < n && valuesBlock[i] !== '(') i += 1;
    if (i >= n) break;
    i += 1; // skip '('
    const fields = [];
    while (i < n) {
      while (i < n && /\s/.test(valuesBlock[i])) i += 1;
      if (valuesBlock[i] === ')') {
        i += 1;
        break;
      }
      if (valuesBlock[i] === "'") {
        i += 1;
        let str = '';
        while (i < n) {
          if (valuesBlock[i] === "'" && valuesBlock[i + 1] === "'") {
            str += "'";
            i += 2;
          } else if (valuesBlock[i] === '\\' && i + 1 < n) {
            str += valuesBlock[i + 1];
            i += 2;
          } else if (valuesBlock[i] === "'") {
            i += 1;
            break;
          } else {
            str += valuesBlock[i];
            i += 1;
          }
        }
        fields.push(str);
      } else {
        let token = '';
        while (i < n && valuesBlock[i] !== ',' && valuesBlock[i] !== ')') {
          token += valuesBlock[i];
          i += 1;
        }
        const trimmed = token.trim();
        if (trimmed.toUpperCase() === 'NULL') {
          fields.push(null);
        } else if (/^-?\d+$/.test(trimmed)) {
          fields.push(Number.parseInt(trimmed, 10));
        } else {
          fields.push(trimmed);
        }
      }
      while (i < n && /\s/.test(valuesBlock[i])) i += 1;
      if (valuesBlock[i] === ',') i += 1;
      else if (valuesBlock[i] === ')') {
        i += 1;
        break;
      }
    }
    if (fields.length > 0) rows.push(fields);
  }
  return rows;
}

function extractInsertValues(sql, tableName) {
  const re = new RegExp(`INSERT\\s+INTO\\s+${tableName}\\s*\\([^)]*\\)\\s*VALUES\\s*([\\s\\S]*?);`, 'gi');
  const rows = [];
  let match;
  while ((match = re.exec(sql)) !== null) {
    rows.push(...parseSqlTuples(match[1]));
  }
  return rows;
}

function escapePgnTag(val) {
  return String(val).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]+/g, ' ').trim();
}

function formatPgnDate(sqlDate) {
  if (!sqlDate || typeof sqlDate !== 'string') return '????.??.??';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(sqlDate.trim());
  if (!m) return '????.??.??';
  // The MySQL schema stores year-only dates as YYYY-01-01; emit honest YYYY.??.?? rather than fabricating Jan 1.
  if (m[2] === '01' && m[3] === '01') return `${m[1]}.??.??`;
  return `${m[1]}.${m[2]}.${m[3]}`;
}

const inputPath = process.argv[2] ?? 'datasets/raw/world_championship_1886_2008_mit.sql';
const outputPath = process.argv[3] ?? 'datasets/raw/world_championship_1886_2008_mit.pgn';

const sql = fs.readFileSync(path.resolve(inputPath), 'utf8');
const players = new Map();
for (const row of extractInsertValues(sql, 'Player')) {
  const [id, first, last] = row;
  // Format "Last, First" matching standard PGN naming convention
  players.set(id, `${last}, ${first}`);
}

const events = new Map();
for (const row of extractInsertValues(sql, 'Event')) {
  const [id, name, city, country] = row;
  const site = [city, country].filter(Boolean).join(', ') || '?';
  events.set(id, {name, site});
}

const openings = new Map();
for (const row of extractInsertValues(sql, 'Opening')) {
  const [eco, name] = row;
  openings.set(eco, name);
}

const games = extractInsertValues(sql, 'Game');
const pgnBlocks = [];
let skippedEmptyMoves = 0;

for (const row of games) {
  const [, whiteId, blackId, eventId, eco, result, date, moves, round, timeControl] = row;
  if (!moves || typeof moves !== 'string' || !moves.trim()) {
    skippedEmptyMoves += 1;
    continue;
  }
  const ev = events.get(eventId) ?? {name: '?', site: '?'};
  const white = players.get(whiteId) ?? '?';
  const black = players.get(blackId) ?? '?';
  const pgnDate = formatPgnDate(date);
  const opening = eco ? openings.get(eco) : undefined;

  const headers = [
    ['Event', ev.name],
    ['Site', ev.site],
    ['Date', pgnDate],
    ['Round', round ?? '?'],
    ['White', white],
    ['Black', black],
    ['Result', result ?? '*'],
  ];
  if (eco) headers.push(['ECO', eco]);
  if (opening) headers.push(['Opening', opening]);
  if (timeControl) headers.push(['TimeControl', timeControl]);

  const headerText = headers.map(([k, v]) => `[${k} "${escapePgnTag(v)}"]`).join('\n');
  const cleanMoves = moves.trim().replace(/\s+/g, ' ');
  pgnBlocks.push(`${headerText}\n\n${cleanMoves} ${result ?? '*'}`);
}

fs.mkdirSync(path.dirname(path.resolve(outputPath)), {recursive: true});
fs.writeFileSync(path.resolve(outputPath), `${pgnBlocks.join('\n\n')}\n`, 'utf8');

console.log(
  JSON.stringify(
    {
      inputPath,
      outputPath,
      playersParsed: players.size,
      eventsParsed: events.size,
      openingsParsed: openings.size,
      gamesParsed: games.length,
      gamesWritten: pgnBlocks.length,
      skippedEmptyMoves,
      outputBytes: fs.statSync(path.resolve(outputPath)).size,
    },
    null,
    2,
  ),
);
