'use strict';
// Kompyuterda ishlaganda: Node ichidagi SQLite.
const { DatabaseSync } = require('node:sqlite');

module.exports = function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  const stmts = new Map();
  return {
    exec: (sql) => db.exec(sql),
    q(sql) {
      if (!stmts.has(sql)) stmts.set(sql, db.prepare(sql));
      return stmts.get(sql);
    },
    close: () => db.close(),
  };
};
