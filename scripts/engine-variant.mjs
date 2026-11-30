#!/usr/bin/env node
/* scripts/engine-variant.mjs — muat engine heatmap dengan LEVERAGE_MIX /
 * MAINTENANCE_MARGIN yang ditukar IN-MEMORY (tanpa menyentuh file engine).
 *
 * Dipakai backtest + kalibrasi supaya mix kandidat bisa dievaluasi lewat
 * KODE ENGINE YANG SAMA PERSIS (bukan re-implementasi). File engine di disk
 * tidak pernah diubah oleh modul ini.
 *
 * loadEngineVariant({ mix, mm }):
 *   mix: [{ lev, w }, ...] (bobot harus berjumlah 1) atau null = bawaan.
 *   mm:  maintenance margin (mis. 0.005) atau null = bawaan.
 * Return: API engine yang sama seperti require('.../liquidationHeatmap.js').
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENGINE_PATH = join(__dirname, '..', 'src', 'engines', 'liquidationHeatmap.js');

export const BASE_MIX = [
    { lev: 5, w: 0.15 },
    { lev: 10, w: 0.30 },
    { lev: 20, w: 0.30 },
    { lev: 50, w: 0.20 },
    { lev: 100, w: 0.05 },
];
export const BASE_MM = 0.005;

export function validateMix(mix) {
    if (!Array.isArray(mix) || mix.length === 0) throw new Error('mix harus array tak kosong');
    let sum = 0;
    for (const m of mix) {
        if (!(m.lev > 0) || !(m.w >= 0)) throw new Error('mix tidak valid: ' + JSON.stringify(m));
        sum += m.w;
    }
    if (Math.abs(sum - 1) > 1e-6) throw new Error('bobot mix harus berjumlah 1 (dapat ' + sum + ')');
}

export function loadEngineVariant(opts) {
    opts = opts || {};
    let src = readFileSync(ENGINE_PATH, 'utf8');
    if (opts.mix) {
        validateMix(opts.mix);
        const mixSrc = 'var LEVERAGE_MIX = [\n' +
            opts.mix.map((m) => '        { lev: ' + m.lev + ', w: ' + m.w + ' }').join(',\n') +
            '\n    ];';
        const mixRe = /var LEVERAGE_MIX = \[[\s\S]*?\n    \];/;
        if (!mixRe.test(src)) {
            throw new Error('gagal menukar LEVERAGE_MIX di source engine (pola tidak cocok)');
        }
        src = src.replace(mixRe, mixSrc);
    }
    if (opts.mm != null) {
        if (!(opts.mm > 0) || opts.mm >= 1) throw new Error('mm tidak valid: ' + opts.mm);
        const mmRe = /var MAINTENANCE_MARGIN = [0-9.]+;/;
        if (!mmRe.test(src)) throw new Error('gagal menukar MAINTENANCE_MARGIN di source engine');
        src = src.replace(mmRe, 'var MAINTENANCE_MARGIN = ' + opts.mm + ';');
    }
    // Kompilasi source engine (UMD) dengan `module` palsu — sama seperti
    // require(), hanya saja source-nya sudah ditukar lebih dulu.
    const module = { exports: {} };
    const fn = new Function('module', 'exports', 'require', src);
    fn(module, module.exports, (id) => { throw new Error('engine tidak boleh require: ' + id); });
    if (!module.exports || typeof module.exports.buildIntensityGrid !== 'function') {
        throw new Error('engine variant gagal dimuat (buildIntensityGrid hilang)');
    }
    return module.exports;
}
