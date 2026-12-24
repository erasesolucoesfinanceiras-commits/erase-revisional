#!/usr/bin/env node
// Baixa a série histórica MENSAL do Banco Central (SGS 25471: taxa média mensal de juros,
// pessoas físicas, aquisição de veículos, em % ao mês, desde 06/2000) e grava
// assets/data/bcb-veiculos.json, usado pela calculadora para comparar a taxa do contrato
// com a média do mês em que ele foi assinado.
//   node scripts/update-bcb.js        (rodado pelo workflow .github/workflows/bcb.yml)
const fs = require('fs');
const path = require('path');

const SERIE_SGS = Number(process.env.BCB_SERIE || 25471);
const OUT = process.env.BCB_SAIDA || path.join(__dirname, '..', 'assets', 'data', 'bcb-veiculos.json'); // BCB_SAIDA/BCB_URL: só para testes
const URL = process.env.BCB_URL || `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${SERIE_SGS}/dados?formato=json`;
// Reserva: só os últimos 24 meses (resposta pequena), mesclados na série já gravada. Usada quando a série completa não vem.
const URL_ULTIMOS = process.env.BCB_URL_ULTIMOS || `https://api.bcb.gov.br/dados/serie/bcdata.sgs.${SERIE_SGS}/dados/ultimos/24?formato=json`;
const ESCALA = Number(process.env.BCB_ESPERA_ESCALA ?? 1); // testes usam 0.001
const ESPERAS_S = [5, 15, 30, 60, 90]; // ~3 min no total: o BC às vezes devolve uma página XML de erro (HTTP 200) por alguns minutos

/** Baixa e confere que veio JSON (em 14/12 e 18/12/2026 o BC respondeu XML com HTTP 200 nas 4 tentativas). */
async function baixar(url, tentativas = ESPERAS_S.length + 1) {
  let erro;
  for (let t = 1; t <= tentativas; t++) {
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
      const texto = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (!/^\s*[[{]/.test(texto)) throw new Error(`o BC respondeu ${/^\s*</.test(texto) ? 'XML/HTML' : 'texto'} em vez de JSON (início: ${texto.replace(/\s+/g, ' ').slice(0, 120)})`);
      return JSON.parse(texto);
    } catch (e) {
      erro = e; console.error(`Tentativa ${t} falhou: ${e.message}`);
      if (t < tentativas) await new Promise((r) => setTimeout(r, ESPERAS_S[t - 1] * 1000 * ESCALA));
    }
  }
  throw new Error(`Não foi possível baixar ${url}: ${erro && erro.message}`);
}

const paraValores = (linhas) => {
  const valores = {};
  for (const { data, valor } of linhas) {
    const [, mm, aaaa] = String(data).split('/'); // dd/mm/aaaa
    const v = parseFloat(String(valor).replace(',', '.'));
    if (Number.isFinite(v)) valores[`${aaaa}-${mm}`] = v;
  }
  return valores;
};

const hojeBR = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
/** Se a série baixada é igual à gravada, mantém a data antiga (nada mudou); se mudou, é a data de hoje (Brasília). */
function dataDaAtualizacao(valores) {
  try { const antigo = JSON.parse(fs.readFileSync(OUT, 'utf8')); if (JSON.stringify(antigo.valores) === JSON.stringify(valores) && antigo.atualizado_em) return antigo.atualizado_em; } catch (e) { /* primeira gravação */ }
  return hojeBR();
}

(async () => {
  let valores;
  try {
    const linhas = await baixar(URL);
    if (!Array.isArray(linhas) || !linhas.length) throw new Error('Série vazia');
    valores = paraValores(linhas);
  } catch (e) {
    // Reserva: últimos 24 meses por cima da série já gravada (o histórico antigo não muda).
    let antigo; try { antigo = JSON.parse(fs.readFileSync(OUT, 'utf8')).valores; } catch { /* sem série gravada */ }
    if (!antigo || Object.keys(antigo).length < 200) throw e;
    console.error(`Série completa indisponível (${e.message}). Tentando a reserva: últimos 24 meses.`);
    const linhas = await baixar(URL_ULTIMOS, 3);
    if (!Array.isArray(linhas) || !linhas.length) throw new Error('Reserva (últimos 24 meses) veio vazia');
    valores = { ...antigo, ...paraValores(linhas) };
    console.log('Reserva usada: últimos 24 meses mesclados na série gravada.');
  }
  const meses = Object.keys(valores).sort();
  const ultimo = valores[meses[meses.length - 1]];

  // Travas: nunca sobrescrever com dados parciais ou na unidade errada (% ao ano ≈ 20–60).
  if (meses.length < 200) throw new Error(`Série curta demais (${meses.length} meses) — abortando.`);
  if (!(ultimo > 0.3 && ultimo < 8)) throw new Error(`Último valor (${ultimo}) não parece % ao mês — confira a série ${SERIE_SGS}.`);
  if (meses.some((m) => !(valores[m] > 0 && valores[m] < 20))) throw new Error('Há valores fora do intervalo plausível para % ao mês.');

  const json = {
    serie: SERIE_SGS,
    descricao: 'Taxa média mensal de juros - pessoas físicas - aquisição de veículos (% ao mês)',
    fonte: `Banco Central do Brasil — SGS ${SERIE_SGS}`,
    conferido_em: hojeBR(), // data da última consulta ao BCB que funcionou e trouxe dados (se a consulta falhar, o script sai antes e a anterior fica)
    atualizado_em: dataDaAtualizacao(valores), // data REAL em que a série mudou (a capa mostra "Taxas do Banco Central atualizadas em ...")
    primeiro_mes: meses[0], ultimo_mes: meses[meses.length - 1],
    valores,
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(json, null, 1) + '\n');
  console.log(`OK — ${meses.length} meses (${json.primeiro_mes} a ${json.ultimo_mes}); último valor: ${ultimo}% a.m.`);
})().catch((e) => { console.error(e.message); process.exit(1); });
