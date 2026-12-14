'use strict';
// Per-model data for the guide, the builder prompt and the linter. Facts live in guide/models.json (sourced from
// guide/research.md); this module only loads them and supplies defaults.
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'guide', 'models.json');
const DEFAULT_LINT = { descriptionMaxChars: 1024, bodyTokenBudget: 1500, maxShouts: 3 };

function load() {
  let data;
  try { data = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { data = { models: [] }; }
  for (const m of data.models) m.lint = { ...DEFAULT_LINT, ...(m.lint || {}) };
  return data;
}

function models() { return load().models; }

function modelById(id) {
  const all = models();
  return all.find(m => m.id === id) || all[0] || { id, label: id, lint: { ...DEFAULT_LINT }, writing: [] };
}

module.exports = { models, modelById, load, FILE };
