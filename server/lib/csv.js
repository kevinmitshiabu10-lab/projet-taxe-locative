'use strict';
/* CSV pour Excel (séparateur « ; », accents conservés grâce au BOM).
   Protection contre l'injection de formule : une cellule commençant par = + - @ est préfixée d'une apostrophe,
   sinon un nom saisi comme « =HYPERLINK(...) » serait exécuté à l'ouverture dans Excel. */
const cellule = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

const versCsv = (entetes, lignes) => '﻿' + [entetes, ...lignes].map(l => l.map(cellule).join(';')).join('\r\n') + '\r\n';

module.exports = { versCsv };
