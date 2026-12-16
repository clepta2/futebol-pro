/**
 * worker.js — Futebol Pro API Anycast
 * Cloudflare Worker Anycast para Dados Esportivos de Alta Performance (<5ms Anycast)
 * 
 * Cobertura Completa:
 * - Brasileirão Série A & B, Copa do Brasil, Libertadores, Sul-Americana
 * - UEFA Champions League, Premier League, LaLiga, Serie A Itália, Bundesliga
 * - Tabelas de Classificação em Tempo Real (Live Edge Cache + Fallback Soberano)
 * - Jogos, Rodadas, Placares e Lances Ao Vivo
 * - Base Soberana de Clubes, Escudos Oficiais, Estádios e Capacidades
 * - Artilharia, Assistências e Cartões
 * - Simulador de Confronto Direto (Head-to-Head / Elo Rating e Probabilidades)
 * - Renderizador Vetorial SVG de Cards de Jogo e Exportação Universal (JSON, CSV, XML)
 * 
 * @license MIT
 * @see https://github.com/clepta2/futebol-pro
 */

import {
  COMPETICOES,
  ESTADIOS,
  CLUBES,
  TABELAS_SOBERANAS,
  ARTILHARIA_CONSOLIDADA,
  JOGADORES_CONSOLIDADOS,
  JOGOS_ANTIGOS_HISTORICOS,
  JOGOS_FUTUROS_CALENDARIO,
  RETROSPECTO_CLASSICOS,
  CONFRONTOS_DIRETOS_ATLETAS,
  CORRIDA_MELHOR_DA_TEMPORADA,
  SELECAO_DA_TEMPORADA,
  calcularProbabilidadeConfronto,
  compararJogadores,
  compararCarreiras,
  analisarJogadorComMotor,
  renderDashboardAtletaSvg,
  renderComparacaoCarreirasSvg,
  renderCampo2dPosicaoBolaSvg,
  renderGraficoEstatisticoPartidaSvg,
  renderCardPartidaSvg,
  renderRadarAtletaSvg,
  renderCamisaSvg,
  renderAvatarJogadorSvg,
  analisarXgPartida,
  renderShotMapSvg,
  renderHeatmapSvg,
  calcularMercadosOdds,
  projetarClassificacao,
  calcularPontuacaoFantasy,
  RANKING_RODADA_FANTASY,
  SCOUTING_SUB21_TALENTOS,
  MATA_MATA_TORNEIOS,
  ARBITROS_OFICIAIS,
  calcularHandicapAsiatico,
  renderChaveamentoMataMataSvg,
  renderClassicoGaugeSvg,
  CHUTEIRA_DE_OURO_MUNDIAL,
  RANKING_FIFA_SELECOES,
  calcularMomentumPartida,
  renderMomentumSvg,
  renderChuteiraDeOuroSvg,
  TOP_TRANSFERENCIAS_MUNDIAIS,
  VALOR_MERCADO_CLUBES,
  CROSSWALK_ENTIDADES,
  calcularMatchRating,
  obterStreaksConfronto,
  calcularXgAvancado,
  renderRelatorioScoutingHtml,
  obterDesfalquesClube,
  renderEscalacoesTaticasSvg,
  calcularProbabilidadeAoVivo,
  exportarTabelaCsv,
  exportarTabelaXml
} from './dados-futebol.js';

import {
  ELENCOS_SERIE_A_SOBERANOS,
  PREMIER_LEAGUE_2026_SOBERANO,
  LALIGA_2026_SOBERANO,
  COPA_DO_MUNDO_2026_SOBERANO,
  BRASILEIRAO_HISTORICO_SOBERANO
} from './dados/index.js';

import { WIDGET_JS_CONTENT } from './widget-content.js';
import { STYLES_CSS, HTML_INDEX, DADOS_FUTEBOL_JS, FUTEBOL_PRO_SDK_JS, PONTE_ICONS_JS, OZPRO_MARK_SVG } from './site-assets.js';

const webhooksRegistry = new Map();

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key',
  'Access-Control-Max-Age': '86400',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Ponte-Version': '3.0.0'
};

// ─── MATRIZ OFICIAL DE PLANOS (PADRÃO PONTE SUITE - ATÉ 86.400 REQ/DIA) ───
const PLANOS_CONFIG = {
  free: {
    nome: 'Free / Sandbox',
    rpm: 30,
    cotaDiaria: 500,
    prefixo: 'fut_free_',
    cadencia: '30 RPM (0.5 req/s)',
    janelaSegundos: 86400
  },
  starter: {
    nome: 'Starter 86.400 (1 req/s 24/7)',
    rpm: 60,
    cotaDiaria: 86400,
    prefixo: 'fut_start_',
    cadencia: '1 req/s contínuo 24/7',
    janelaSegundos: 86400
  },
  pro: {
    nome: 'Pro (5 req/s)',
    rpm: 300,
    cotaDiaria: 250000,
    prefixo: 'fut_pro_',
    cadencia: '5 req/s contínuo',
    janelaSegundos: 86400
  },
  business: {
    nome: 'Business Enterprise (20 req/s)',
    rpm: 1200,
    cotaDiaria: 1000000,
    prefixo: 'fut_biz_',
    cadencia: '20 req/s contínuo',
    janelaSegundos: 86400
  },
  master: {
    nome: 'Master Admin (Bypass Ilimitado)',
    rpm: 3000,
    cotaDiaria: Infinity,
    prefixo: 'fut_master_',
    cadencia: 'Ilimitada (Sub-5ms Anycast)',
    janelaSegundos: 86400
  }
};

const minuteBuckets = new Map();
const dailyBuckets = new Map();
const edgeCache = new Map();
const WINDOW_MINUTE_MS = 60 * 1000;
const WINDOW_DAILY_MS = 86400 * 1000;
const BOOT_TIME = Date.now();

function resolverPlanoEChave(request) {
  const authHeader = request.headers.get('Authorization') || '';
  const xApiKey = request.headers.get('x-api-key') || '';
  const url = new URL(request.url);
  const queryKey = url.searchParams.get('key') || url.searchParams.get('api_key') || '';

  let token = '';
  if (authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  } else if (xApiKey) {
    token = xApiKey.trim();
  } else if (queryKey) {
    token = queryKey.trim();
  }

  if (!token) {
    const clientIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || 'anonymous_ip';
    return { plano: 'free', keyId: `ip_${clientIp}`, config: PLANOS_CONFIG.free, isAnonymous: true };
  }

  if (token.startsWith('fut_master_') || token === 'fut_master_key_bypass') {
    return { plano: 'master', keyId: token, config: PLANOS_CONFIG.master, isAnonymous: false };
  }
  if (token.startsWith('fut_biz_')) {
    return { plano: 'business', keyId: token, config: PLANOS_CONFIG.business, isAnonymous: false };
  }
  if (token.startsWith('fut_pro_')) {
    return { plano: 'pro', keyId: token, config: PLANOS_CONFIG.pro, isAnonymous: false };
  }
  if (token.startsWith('fut_start_')) {
    return { plano: 'starter', keyId: token, config: PLANOS_CONFIG.starter, isAnonymous: false };
  }
  if (token.startsWith('fut_free_') || token.startsWith('fut_test_')) {
    return { plano: 'free', keyId: token, config: PLANOS_CONFIG.free, isAnonymous: false };
  }

  return { plano: 'starter', keyId: token, config: PLANOS_CONFIG.starter, isAnonymous: false };
}

function aplicarRateLimit(keyId, config) {
  const now = Date.now();

  let dailyBucket = dailyBuckets.get(keyId);
  if (!dailyBucket || now > dailyBucket.resetAt) {
    dailyBucket = { count: 0, resetAt: now + WINDOW_DAILY_MS };
    dailyBuckets.set(keyId, dailyBucket);
  }

  let minBucket = minuteBuckets.get(keyId);
  if (!minBucket || now > minBucket.resetAt) {
    minBucket = { count: 0, resetAt: now + WINDOW_MINUTE_MS };
    minuteBuckets.set(keyId, minBucket);
  }

  if (minuteBuckets.size > 10000) {
    for (const [k, v] of minuteBuckets) {
      if (now > v.resetAt) minuteBuckets.delete(k);
    }
  }
  if (dailyBuckets.size > 10000) {
    for (const [k, v] of dailyBuckets) {
      if (now > v.resetAt) dailyBuckets.delete(k);
    }
  }

  const isMaster = config.cotaDiaria === Infinity;
  const resetMinSeconds = Math.max(1, Math.ceil((minBucket.resetAt - now) / 1000));
  const resetDailySeconds = Math.max(1, Math.ceil((dailyBucket.resetAt - now) / 1000));

  if (!isMaster && dailyBucket.count >= config.cotaDiaria) {
    return {
      ok: false,
      error: 'DAILY_LIMIT_EXCEEDED',
      message: `Cota diária de requisições excedida para o plano ${config.nome} (${config.cotaDiaria} req/86400s).`,
      plano: config.nome,
      cotaDiaria: config.cotaDiaria,
      limit: config.rpm,
      remaining: Math.max(0, config.rpm - minBucket.count),
      resetAt: minBucket.resetAt,
      dailyLimit: config.cotaDiaria,
      dailyRemaining: 0,
      dailyResetAt: dailyBucket.resetAt,
      resetSeconds: resetDailySeconds
    };
  }

  if (minBucket.count >= config.rpm) {
    return {
      ok: false,
      error: 'RATE_LIMIT_EXCEEDED',
      message: `Limite de requisições por minuto excedido para o plano ${config.nome} (${config.rpm} RPM).`,
      plano: config.nome,
      limit: config.rpm,
      remaining: 0,
      resetAt: minBucket.resetAt,
      dailyLimit: config.cotaDiaria,
      dailyRemaining: Math.max(0, config.cotaDiaria - dailyBucket.count),
      dailyResetAt: dailyBucket.resetAt,
      resetSeconds: resetMinSeconds
    };
  }

  minBucket.count++;
  dailyBucket.count++;

  return {
    ok: true,
    plano: config.nome,
    limit: config.rpm,
    remaining: Math.max(0, config.rpm - minBucket.count),
    resetAt: minBucket.resetAt,
    dailyLimit: config.cotaDiaria,
    dailyRemaining: isMaster ? 'unlimited' : Math.max(0, config.cotaDiaria - dailyBucket.count),
    dailyResetAt: dailyBucket.resetAt,
    resetSeconds: resetMinSeconds
  };
}

function gerarHeadersRateLimit(auth, rateInfo) {
  return {
    'x-futebol-plan': auth.plano || 'free',
    'x-futebol-ratelimit-limit': String(rateInfo.limit || 30),
    'x-futebol-ratelimit-remaining': String(rateInfo.remaining !== undefined ? rateInfo.remaining : 0),
    'x-futebol-ratelimit-reset': String(rateInfo.resetAt || Math.floor((Date.now() + 60000) / 1000)),
    'x-futebol-daily-limit': String(rateInfo.dailyLimit || 500),
    'x-futebol-daily-remaining': String(rateInfo.dailyRemaining !== undefined ? rateInfo.dailyRemaining : 0),
    'x-futebol-engine': 'Ponte Edge Anycast v2.0 (Sub-5ms RAM + KV Storage)'
  };
}

// ─── CAMADA DE ARMAZENAMENTO PERSISTENTE (RAM ANYCAST + CLOUDFLARE KV) ───
async function getStorageData(key, env) {
  const ram = edgeCache.get(key);
  if (ram && Date.now() < ram.expiresAt) {
    return ram.data;
  }
  if (env && env.FUTEBOL_KV) {
    try {
      const kvVal = await env.FUTEBOL_KV.get(key, 'json');
      if (kvVal) {
        edgeCache.set(key, { data: kvVal, expiresAt: Date.now() + 60000 });
        return kvVal;
      }
    } catch (_) {}
  }
  return null;
}

async function putStorageData(key, data, ttlSeconds, env, ctx) {
  edgeCache.set(key, {
    data,
    expiresAt: Date.now() + (ttlSeconds * 1000),
    atualizadoEm: new Date().toISOString()
  });

  if (env && env.FUTEBOL_KV) {
    const putPromise = env.FUTEBOL_KV.put(key, JSON.stringify(data), {
      expirationTtl: Math.max(60, ttlSeconds)
    }).catch(() => {});

    if (ctx && ctx.waitUntil) {
      ctx.waitUntil(putPromise);
    }
  }
}

// ─── BUSCA AO VIVO COM EDGE CACHE E FALLBACK SOBERANO ───
async function fetchTabelaLive(campeonatoSlug, env, ctx) {
  const comp = COMPETICOES[campeonatoSlug];
  if (!comp) return null;

  const cacheKey = `standings_${comp.codigoEspn}`;
  const cached = await getStorageData(cacheKey, env);
  if (cached) {
    return { tabela: cached, fonte: 'persistent_kv_storage', atualizadoEm: new Date().toISOString() };
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const resp = await fetch(`https://site.api.espn.com/apis/v2/sports/soccer/${comp.codigoEspn}/standings`, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-EdgeWorker/1.0' }
    });
    clearTimeout(timeout);

    if (resp.ok) {
      const json = await resp.json();
      const entries = json.children?.[0]?.standings?.entries || [];
      if (entries.length > 0) {
        const tabelaFormatada = entries.map(e => {
          const s = {};
          (e.stats || []).forEach(st => { s[st.name] = st.value; });
          const j = s.gamesPlayed || 0;
          const pts = s.points || 0;
          const pos = s.rank || 0;
          
          let zona = 'Permanência';
          if (campeonatoSlug === 'brasileirao-a') {
            if (pos <= 4) zona = 'Libertadores (G4)';
            else if (pos <= 6) zona = 'Pré-Libertadores';
            else if (pos <= 12) zona = 'Sul-Americana';
            else if (pos >= 17) zona = 'Rebaixamento (Z4)';
          } else if (campeonatoSlug === 'premier-league' || campeonatoSlug === 'la-liga') {
            if (pos <= 4) zona = 'Champions League';
            else if (pos <= 6) zona = 'Europa / Conference League';
            else if (pos >= 18) zona = 'Rebaixamento';
          }

          return {
            pos,
            time: e.team.displayName,
            sigla: e.team.abbreviation,
            logo: e.team.logos?.[0]?.href || '',
            pts,
            j,
            v: s.wins || 0,
            e: s.ties || 0,
            d: s.losses || 0,
            gp: s.pointsFor || 0,
            gc: s.pointsAgainst || 0,
            sg: s.pointDifferential || 0,
            aproveitamento: j > 0 ? Number(((pts / (j * 3)) * 100).toFixed(1)) : 0,
            zona
          };
        });

        await putStorageData(cacheKey, tabelaFormatada, 180, env, ctx);

        return { tabela: tabelaFormatada, fonte: 'live_upstream', atualizadoEm: new Date().toISOString() };
      }
    }
  } catch (err) {
    // Falha de rede ou timeout — aciona fallback soberano instantâneo
  }

  // Fallback Soberano
  const soberana = TABELAS_SOBERANAS[campeonatoSlug];
  if (soberana) {
    return { tabela: soberana, fonte: 'soberana_fallback', atualizadoEm: new Date().toISOString() };
  }

  return null;
}

async function fetchScoreboardLive(campeonatoSlug, env, ctx) {
  const comp = COMPETICOES[campeonatoSlug];
  if (!comp) return [];

  const cacheKey = `scoreboard_${comp.codigoEspn}`;
  const cached = await getStorageData(cacheKey, env);
  if (cached) {
    return cached;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const resp = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${comp.codigoEspn}/scoreboard`, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-EdgeWorker/1.0' }
    });
    clearTimeout(timeout);

    if (resp.ok) {
      const json = await resp.json();
      const events = json.events || [];
      const partidas = events.map(ev => {
        const compEvent = ev.competitions?.[0] || {};
        const homeComp = (compEvent.competitors || []).find(c => c.homeAway === 'home') || {};
        const awayComp = (compEvent.competitors || []).find(c => c.homeAway === 'away') || {};
        const statusType = ev.status?.type || {};

        return {
          id: ev.id,
          data: ev.date,
          status: statusType.name === 'STATUS_IN_PROGRESS' 
            ? 'ao_vivo' 
            : statusType.completed 
              ? 'encerrado' 
              : 'agendado',
          statusDescricao: statusType.description || 'Agendado',
          tempoJogo: ev.status?.displayClock || "0'",
          minuto: ev.status?.clock || 0,
          campeonato: comp.nome,
          campeonatoSlug: comp.slug,
          mandante: {
            id: homeComp.id,
            nome: homeComp.team?.displayName || 'Mandante',
            sigla: homeComp.team?.abbreviation || 'MAN',
            logo: homeComp.team?.logo || homeComp.team?.logos?.[0]?.href || '',
            placar: parseInt(homeComp.score || '0', 10)
          },
          visitante: {
            id: awayComp.id,
            nome: awayComp.team?.displayName || 'Visitante',
            sigla: awayComp.team?.abbreviation || 'VIS',
            logo: awayComp.team?.logo || awayComp.team?.logos?.[0]?.href || '',
            placar: parseInt(awayComp.score || '0', 10)
          },
          estadio: compEvent.venue?.fullName || 'Estádio Oficial',
          cidade: compEvent.venue?.address?.city || 'Brasil'
        };
      });

      await putStorageData(cacheKey, partidas, 30, env, ctx);

      return partidas;
    }
  } catch (err) {
    // Fallback silencioso
  }

  return [];
}

// ─── BUSCA DE TODOS OS JOGOS DO MUNDO (GLOBAL LIVE SCOREBOARD) ───
function normalizarDataYmd(dataParam) {
  const now = new Date();
  if (!dataParam || dataParam === 'hoje' || dataParam === 'today') {
    return now.toISOString().slice(0, 10).replace(/-/g, '');
  }
  if (dataParam === 'ontem' || dataParam === 'yesterday') {
    const yesterday = new Date(now.getTime() - 86400000);
    return yesterday.toISOString().slice(0, 10).replace(/-/g, '');
  }
  if (dataParam === 'amanha' || dataParam === 'tomorrow') {
    const tomorrow = new Date(now.getTime() + 86400000);
    return tomorrow.toISOString().slice(0, 10).replace(/-/g, '');
  }
  return String(dataParam).replace(/-/g, '').slice(0, 8);
}

async function fetchJogosMundoLive(dataParam, env, ctx) {
  const ymd = normalizarDataYmd(dataParam);
  const cacheKey = `mundo_header_${ymd}`;
  const cached = await getStorageData(cacheKey, env);
  if (cached && Array.isArray(cached) && cached.length > 0) {
    return cached;
  }

  const mapIds = new Set();
  const todosJogos = [];

  // ─── PROVEDOR 1: ESPN Scoreboard Header Global ───
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);

    const url = `https://site.web.api.espn.com/apis/v2/scoreboard/header?sport=soccer&dates=${ymd}`;
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    clearTimeout(timeout);

    if (resp.ok) {
      const json = await resp.json();
      const leagues = json.sports?.[0]?.leagues || [];

      for (const l of leagues) {
        for (const ev of l.events || []) {
          if (mapIds.has(ev.id)) continue;
          mapIds.add(ev.id);

          const home = (ev.competitors || []).find(c => c.homeAway === 'home') || {};
          const away = (ev.competitors || []).find(c => c.homeAway === 'away') || {};
          const fullStatus = ev.fullStatus || {};
          const statusType = fullStatus.type || {};

          let status = 'agendado';
          if (statusType.state === 'in') {
            status = 'ao_vivo';
          } else if (statusType.completed || statusType.state === 'post') {
            status = 'encerrado';
          }

          const placarCasa = home.score !== '' && home.score !== undefined ? parseInt(home.score, 10) : null;
          const placarVisitante = away.score !== '' && away.score !== undefined ? parseInt(away.score, 10) : null;

          todosJogos.push({
            id: ev.id,
            data: ev.date,
            horaUtc: ev.date ? ev.date.slice(11, 16) : '',
            campeonato: l.name || 'Futebol Internacional',
            campeonatoSlug: l.slug || 'soccer',
            status,
            statusDescricao: statusType.shortDetail || statusType.description || ev.summary || 'Agendado',
            tempoJogo: fullStatus.displayClock || "0'",
            minuto: fullStatus.clock || 0,
            mandante: {
              id: home.id,
              nome: home.displayName || home.name || 'Mandante',
              sigla: home.abbrev || (home.displayName || '').slice(0, 3).toUpperCase(),
              logo: home.logo || '',
              placar: placarCasa
            },
            visitante: {
              id: away.id,
              nome: away.displayName || away.name || 'Visitante',
              sigla: away.abbrev || (away.displayName || '').slice(0, 3).toUpperCase(),
              logo: away.logo || '',
              placar: placarVisitante
            }
          });
        }
      }
    }
  } catch (_) {}

  // ─── PROVEDOR 2: ESPN Public REST API (all/scoreboard) ───
  if (todosJogos.length === 0) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);

      const resp = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard?dates=${ymd}`, {
        signal: controller.signal,
        headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
      });
      clearTimeout(timeout);

      if (resp.ok) {
        const json = await resp.json();
        for (const ev of json.events || []) {
          if (mapIds.has(ev.id)) continue;
          mapIds.add(ev.id);

          const comp = ev.competitions?.[0] || {};
          const home = (comp.competitors || []).find(c => c.homeAway === 'home') || {};
          const away = (comp.competitors || []).find(c => c.homeAway === 'away') || {};
          const statusType = ev.status?.type || {};

          let status = 'agendado';
          if (statusType.state === 'in') status = 'ao_vivo';
          else if (statusType.completed || statusType.state === 'post') status = 'encerrado';

          const placarCasa = home.score !== '' && home.score !== undefined ? parseInt(home.score, 10) : null;
          const placarVisitante = away.score !== '' && away.score !== undefined ? parseInt(away.score, 10) : null;

          todosJogos.push({
            id: ev.id,
            data: ev.date,
            horaUtc: ev.date ? ev.date.slice(11, 16) : '',
            campeonato: ev.season?.slug || 'Futebol Internacional',
            campeonatoSlug: 'soccer',
            status,
            statusDescricao: statusType.shortDetail || statusType.description || 'Agendado',
            tempoJogo: ev.status?.displayClock || "0'",
            minuto: ev.status?.clock || 0,
            mandante: {
              id: home.id,
              nome: home.team?.displayName || home.team?.name || 'Mandante',
              sigla: home.team?.abbreviation || (home.team?.displayName || '').slice(0, 3).toUpperCase(),
              logo: home.team?.logo || home.team?.logos?.[0]?.href || '',
              placar: placarCasa
            },
            visitante: {
              id: away.id,
              nome: away.team?.displayName || away.team?.name || 'Visitante',
              sigla: away.team?.abbreviation || (away.team?.displayName || '').slice(0, 3).toUpperCase(),
              logo: away.team?.logo || away.team?.logos?.[0]?.href || '',
              placar: placarVisitante
            }
          });
        }
      }
    } catch (_) {}
  }

  // ─── PROVEDOR 3: Feeds Paralelos por Liga Oficial (Brasileirão, Champions, Premier, LaLiga) ───
  if (todosJogos.length === 0) {
    const leagues = [
      { slug: 'bra.1', nome: 'Brasileirão Série A' },
      { slug: 'eng.1', nome: 'Premier League' },
      { slug: 'esp.1', nome: 'LaLiga EA Sports' },
      { slug: 'ita.1', nome: 'Serie A Italiana' },
      { slug: 'ger.1', nome: 'Bundesliga' },
      { slug: 'uefa.champions', nome: 'UEFA Champions League' },
      { slug: 'conmebol.libertadores', nome: 'CONMEBOL Libertadores' }
    ];

    try {
      const promises = leagues.map(async l => {
        try {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), 2500);
          const res = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${l.slug}/scoreboard`, {
            signal: controller.signal,
            headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
          });
          clearTimeout(timeout);

          if (res.ok) {
            const j = await res.json();
            return (j.events || []).map(ev => {
              const comp = ev.competitions?.[0] || {};
              const home = (comp.competitors || []).find(c => c.homeAway === 'home') || {};
              const away = (comp.competitors || []).find(c => c.homeAway === 'away') || {};
              const statusType = ev.status?.type || {};

              let status = 'agendado';
              if (statusType.state === 'in') status = 'ao_vivo';
              else if (statusType.completed || statusType.state === 'post') status = 'encerrado';

              return {
                id: ev.id,
                data: ev.date,
                horaUtc: ev.date ? ev.date.slice(11, 16) : '',
                campeonato: l.nome,
                campeonatoSlug: l.slug,
                status,
                statusDescricao: statusType.shortDetail || statusType.description || 'Agendado',
                tempoJogo: ev.status?.displayClock || "0'",
                mandante: {
                  id: home.id,
                  nome: home.team?.displayName || home.team?.name || 'Mandante',
                  sigla: home.team?.abbreviation || '',
                  logo: home.team?.logo || '',
                  placar: home.score !== '' && home.score !== undefined ? parseInt(home.score, 10) : null
                },
                visitante: {
                  id: away.id,
                  nome: away.team?.displayName || away.team?.name || 'Visitante',
                  sigla: away.team?.abbreviation || '',
                  logo: away.team?.logo || '',
                  placar: away.score !== '' && away.score !== undefined ? parseInt(away.score, 10) : null
                }
              };
            });
          }
        } catch (_) {}
        return [];
      });

      const results = await Promise.all(promises);
      for (const arr of results) {
        for (const j of arr) {
          if (!mapIds.has(j.id)) {
            mapIds.add(j.id);
            todosJogos.push(j);
          }
        }
      }
    } catch (_) {}
  }

  if (todosJogos.length > 0) {
    const todayYmd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const isToday = ymd === todayYmd;
    const ttl = isToday ? 45 : 86400;

    await putStorageData(cacheKey, todosJogos, ttl, env, ctx);
    return todosJogos;
  }

  if (cached) return cached;

  return [];
}

const MAPA_ESPN_TEAMS = {
  'flamengo': { league: 'bra.1', id: '819' },
  'palmeiras': { league: 'bra.1', id: '2029' },
  'sao-paulo': { league: 'bra.1', id: '2026' },
  'corinthians': { league: 'bra.1', id: '874' },
  'santos': { league: 'bra.1', id: '2674' },
  'cruzeiro': { league: 'bra.1', id: '2022' },
  'atletico-mg': { league: 'bra.1', id: '7632' },
  'fluminense': { league: 'bra.1', id: '3445' },
  'botafogo': { league: 'bra.1', id: '6086' },
  'vasco': { league: 'bra.1', id: '3454' },
  'gremio': { league: 'bra.1', id: '6273' },
  'internacional': { league: 'bra.1', id: '1936' },
  'bahia': { league: 'bra.1', id: '9967' },
  'athletico-pr': { league: 'bra.1', id: '3458' },
  'red-bull-bragantino': { league: 'bra.1', id: '6079' },
  'coritiba': { league: 'bra.1', id: '3456' },
  'mirassol': { league: 'bra.1', id: '9169' },
  'vitoria': { league: 'bra.1', id: '3457' },
  'remo': { league: 'bra.1', id: '4936' },
  'chapecoense': { league: 'bra.1', id: '9318' },
  'real-madrid': { league: 'esp.1', id: '86' },
  'barcelona': { league: 'esp.1', id: '83' },
  'manchester-city': { league: 'eng.1', id: '382' },
  'arsenal': { league: 'eng.1', id: '359' },
  'liverpool': { league: 'eng.1', id: '364' }
};

async function fetchRosterLive(clubeSlug) {
  const teamInfo = MAPA_ESPN_TEAMS[clubeSlug] || { league: 'bra.1', id: clubeSlug };
  const cacheKey = `roster_${clubeSlug}`;
  const cached = edgeCache.get(cacheKey);
  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }

  if (teamInfo && teamInfo.id) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4500);
      const resp = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${teamInfo.league}/teams/${teamInfo.id}/roster`, {
        signal: controller.signal,
        headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-RosterWorker/2.0' }
      });
      clearTimeout(timeout);

      if (resp.ok) {
        const json = await resp.json();
        const athletes = (json.athletes || []).map(a => {
          const statsMap = {};
          for (const cat of a.statistics?.splits?.categories || []) {
            for (const st of cat.stats || []) {
              statsMap[st.name] = { valor: st.value, texto: st.displayValue, desc: st.displayName };
            }
          }

          return {
            id: a.id,
            nome: a.displayName || a.fullName,
            nomeCompleto: a.fullName,
            camisa: a.jersey ? parseInt(a.jersey, 10) : null,
            posicao: a.position?.displayName || 'Jogador',
            posicaoSigla: a.position?.abbreviation || 'J',
            idade: a.age || null,
            nacionalidade: a.citizenship || 'Brasil',
            altura: a.displayHeight || null,
            peso: a.displayWeight || null,
            foto: a.headshot?.href || '',
            clube: json.team?.displayName || '',
            clubeSlug: clubeSlug,
            estatisticasReais: {
              jogos: statsMap.appearances?.valor || 0,
              gols: statsMap.totalGoals?.valor || 0,
              assistencias: statsMap.goalAssists?.valor || 0,
              finalizacoes: statsMap.totalShots?.valor || 0,
              finalizacoesNoAlvo: statsMap.shotsOnTarget?.valor || 0,
              cartoesAmarelos: statsMap.yellowCards?.valor || 0,
              cartoesVermelhos: statsMap.redCards?.valor || 0,
              faltasCometidas: statsMap.foulsCommitted?.valor || 0,
              faltasSofridas: statsMap.foulsSuffered?.valor || 0
            }
          };
        });

        if (athletes.length > 0) {
          edgeCache.set(cacheKey, {
            data: athletes,
            expiresAt: now + (2 * 60 * 60 * 1000)
          });
          return athletes;
        }
      }
    } catch (_) {}
  }

  // 1. Verifica se temos o elenco completo baixado localmente em ./dados (Soberania Total)
  if (ELENCOS_SERIE_A_SOBERANOS && ELENCOS_SERIE_A_SOBERANOS[clubeSlug] && ELENCOS_SERIE_A_SOBERANOS[clubeSlug].length > 0) {
    return ELENCOS_SERIE_A_SOBERANOS[clubeSlug];
  }

  const soberanos = JOGADORES_CONSOLIDADOS.filter(j => j.clubeSlug === clubeSlug);
  return soberanos;
}

async function fetchPartidaDetalheLive(partidaId, ligaSlug = 'all', env, ctx) {
  const historico = JOGOS_ANTIGOS_HISTORICOS.find(h => h.id === partidaId);
  if (historico) {
    return { ok: true, tipo: 'jogo_historico', partida: historico };
  }

  const futuro = JOGOS_FUTUROS_CALENDARIO.find(f => f.id === partidaId);
  if (futuro) {
    return { ok: true, tipo: 'jogo_futuro', partida: futuro };
  }

  const cacheKey = `partida_${partidaId}`;
  const cached = await getStorageData(cacheKey, env);
  if (cached) {
    return cached;
  }

  // 1. Tenta consultar o resumo oficial em tempo real da ESPN
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const resp = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${ligaSlug}/summary?event=${partidaId}`, {
      signal: controller.signal,
      headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-SummaryWorker/2.0' }
    });
    clearTimeout(timeout);

    if (resp.ok) {
      const sum = await resp.json();
      const comp = sum.header?.competitions?.[0] || {};
      const home = (comp.competitors || []).find(c => c.homeAway === 'home') || {};
      const away = (comp.competitors || []).find(c => c.homeAway === 'away') || {};

      const keyEvents = (sum.keyEvents || []).map(k => ({
        minuto: k.clock?.displayValue || '',
        tipo: k.type?.text || 'Lance',
        descricao: k.text || '',
        atletas: (k.participants || []).map(p => p.athlete?.displayName).filter(Boolean)
      }));

      const rosters = (sum.rosters || []).map(r => ({
        time: r.team?.displayName || '',
        titulares: (r.roster || []).filter(a => a.starter).map(a => ({
          id: a.athlete?.id,
          nome: a.athlete?.displayName,
          camisa: a.jersey,
          posicao: a.position?.abbreviation,
          capitao: a.captain
        })),
        reservas: (r.roster || []).filter(a => !a.starter).map(a => ({
          id: a.athlete?.id,
          nome: a.athlete?.displayName,
          camisa: a.jersey,
          posicao: a.position?.abbreviation
        }))
      }));

      const estatisticas = (sum.boxscore?.teams || []).map(t => ({
        time: t.team?.displayName,
        stats: Object.fromEntries((t.statistics || []).map(s => [s.label, s.displayValue]))
      }));

      const lanceALance = (sum.commentary || []).map(c => {
        const play = c.play || {};
        return {
          sequencia: c.sequence,
          minuto: c.time?.displayValue || '',
          segundos: c.time?.value || 0,
          tipo: play.type?.text || 'Lance',
          tipoCodigo: play.type?.type || 'play',
          descricao: c.text || '',
          equipe: play.team?.displayName || null,
          atletas: (play.participants || []).map(p => p.athlete?.displayName).filter(Boolean),
          coordenadasCampo: play.fieldPositionX !== undefined ? {
            x: play.fieldPositionX,
            y: play.fieldPositionY,
            vetorDestinoX: play.fieldPosition2X !== undefined ? play.fieldPosition2X : null,
            vetorDestinoY: play.fieldPosition2Y !== undefined ? play.fieldPosition2Y : null,
            alturaGolY: play.goalPositionY !== undefined ? play.goalPositionY : null
          } : null
        };
      });

      const detalhe = {
        ok: true,
        tipo: 'partida_detalhada',
        id: partidaId,
        data: comp.date,
        campeonato: sum.header?.season?.displayName || 'Campeonato',
        status: comp.status?.type?.description || 'Agendado',
        tempoJogo: comp.status?.displayClock || "0'",
        mandante: {
          nome: home.team?.displayName,
          sigla: home.team?.abbreviation,
          placar: home.score,
          logo: home.team?.logos?.[0]?.href
        },
        visitante: {
          nome: away.team?.displayName,
          sigla: away.team?.abbreviation,
          placar: away.score,
          logo: away.team?.logos?.[0]?.href
        },
        infoJogo: {
          estadio: sum.gameInfo?.venue?.fullName || 'Estádio',
          cidade: sum.gameInfo?.venue?.address?.city || '',
          arbitro: (sum.gameInfo?.officials || [])[0]?.displayName || 'Árbitro Oficial'
        },
        golsELances: keyEvents,
        lanceALance,
        escalacoes: rosters,
        estatisticas
      };

      const isLive = comp.status?.type?.state === 'in';
      const ttl = isLive ? 30 : 86400;
      await putStorageData(cacheKey, detalhe, ttl, env, ctx);

      return detalhe;
    }
  } catch (_) {}

  // 2. Se a ESPN não tiver resumo detalhado, procura na lista de jogos do dia (sem inventar lances)
  const jogosHoje = await fetchJogosMundoLive('hoje');
  const jogoHoje = (jogosHoje || []).find(j => j.id === partidaId);
  if (jogoHoje) {
    return {
      ok: true,
      tipo: 'jogo_ao_vivo',
      partida: {
        id: jogoHoje.id,
        campeonato: jogoHoje.campeonato,
        status: jogoHoje.status,
        statusDescricao: jogoHoje.statusDescricao,
        tempoJogo: jogoHoje.tempoJogo,
        mandante: jogoHoje.mandante,
        visitante: jogoHoje.visitante,
        infoJogo: {
          estadio: jogoHoje.estadio || 'Estádio Oficial',
          arbitro: 'Árbitro Oficial'
        },
        golsELances: [],
        lanceALance: [],
        estatisticas: []
      }
    };
  }

  return null;
}

var __headersInlineDefault = {
  async fetch(request, env = {}, ctx) {
    const t0 = performance.now();
    const url = new URL(request.url);

    // 1. CORS Preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // 1.1 Servir Biblioteca Client-Side de Widgets Embeddables (1 Linha de Código)
    if (url.pathname === '/widget.js' || url.pathname === '/api/futebol/widget.js') {
      return new Response(WIDGET_JS_CONTENT, {
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...CORS_HEADERS
        }
      });
    }

    // 1.2 Servir Assets Estáticos do Studio Oficial Anycast
    if (url.pathname === '/ponte-suite.css' || url.pathname === '/styles.css') {
      return new Response(STYLES_CSS, {
        headers: {
          'Content-Type': 'text/css; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
          ...CORS_HEADERS
        }
      });
    }

    if (url.pathname === '/dados-futebol.js') {
      return new Response(DADOS_FUTEBOL_JS, {
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...CORS_HEADERS
        }
      });
    }

    if (url.pathname === '/futebol-pro.js') {
      return new Response(FUTEBOL_PRO_SDK_JS, {
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...CORS_HEADERS
        }
      });
    }

    if (url.pathname === '/ponte-icons.js') {
      return new Response(PONTE_ICONS_JS, {
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
          ...CORS_HEADERS
        }
      });
    }

    if (url.pathname === '/brand/ozpro-mark.svg') {
      return new Response(OZPRO_MARK_SVG, {
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=86400',
          ...CORS_HEADERS
        }
      });
    }

    // 1.3 Servir Studio Visual Oficial na Raiz para Navegadores Web
    const acceptHeader = request.headers.get('Accept') || '';
    if ((url.pathname === '/' || url.pathname === '/app' || url.pathname === '/index.html') && !acceptHeader.includes('application/json')) {
      return new Response(HTML_INDEX, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          ...CORS_HEADERS
        }
      });
    }

    // 2. Health & Telemetria Anycast
    if (url.pathname === '/health' || url.pathname === '/api/futebol/health') {
      const uptimeSec = Math.floor((Date.now() - BOOT_TIME) / 1000);
      return new Response(JSON.stringify({
        ok: true,
        servico: 'Futebol Pro Anycast API',
        versao: '2.0.0',
        status: 'operacional',
        edgeColo: request.cf?.colo || 'GRU (São Paulo)',
        latenciaEdgeMs: Number((performance.now() - t0).toFixed(2)),
        totalClubesCadastrados: Object.keys(CLUBES).length,
        totalEstadiosCadastrados: ESTADIOS.length,
        totalCompeticoes: Object.keys(COMPETICOES).length,
        uptimeSegundos: uptimeSec,
        memoriaCacheIsolate: `${edgeCache.size} chaves ativas`,
        timestamp: new Date().toISOString()
      }), {
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
      });
    }

    // 3. Autenticação e Rate Limiting
    const auth = resolverPlanoEChave(request);
    const rateCheck = aplicarRateLimit(auth.keyId, auth.config);
    const rateHeaders = gerarHeadersRateLimit(auth, rateCheck);

    if (!rateCheck.ok) {
      return new Response(JSON.stringify({
        ok: false,
        erro: rateCheck.error,
        mensagem: rateCheck.message,
        plano: rateCheck.plano,
        limiteRpm: rateCheck.limit,
        cotaDiaria: rateCheck.cotaDiaria,
        sugestaoUpgrade: 'Para limites de 86.400 req/dia (1 req/s contínuo) ou bypass ilimitado, use o plano Starter ou Pro.',
        documentacao: 'https://ponte.ozpro.com.br'
      }), {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': String(rateCheck.resetSeconds || 60),
          ...CORS_HEADERS,
          ...rateHeaders
        }
      });
    }

    const path = url.pathname.replace(/\/$/, '');

    // 4. Documentação / Índice Raiz
    if (path === '' || path === '/api' || path === '/api/futebol') {
      return new Response(JSON.stringify({
        ok: true,
        api: 'Futebol Pro API Anycast',
        versao: '2.0.0',
        descricao: 'Dados em Tempo Real de Futebol Brasileiro e Internacional na Borda Cloudflare Anycast (<5ms)',
        planoAtivo: auth.config.nome,
        limiteRpm: auth.config.rpm,
        cotaDiaria: auth.config.cotaDiaria,
        rotas: {
          mundo: '/api/futebol/mundo [TODOS os jogos do mundo! Suporta ?data=YYYY-MM-DD|hoje|ontem|amanha&status=ao_vivo|encerrado|agendado&liga=slug&busca=termo&agrupadoPorLiga=true]',
          competicoes: '/api/futebol/competicoes',
          tabela: '/api/futebol/tabela/:campeonato [ex: brasileirao-a, premier-league, la-liga]',
          tabelaFormatos: '/api/futebol/tabela/:campeonato?formato=csv|xml|json',
          jogos: '/api/futebol/jogos/:campeonato [ou /api/futebol/jogos/mundo]',
          aoVivo: '/api/futebol/aovivo [Todos os jogos ao vivo no planeta agora]',
          clubes: '/api/futebol/clubes [suporta ?estado=SP&pais=Brasil&busca=flamengo]',
          clubeDetalhe: '/api/futebol/clubes/:slug [ex: flamengo, palmeiras, real-madrid]',
          estadios: '/api/futebol/estadios [suporta ?cidade=Rio de Janeiro&uf=RJ]',
          estadioDetalhe: '/api/futebol/estadios/:slug [ex: maracana, allianz-parque]',
          artilharia: '/api/futebol/artilharia/:campeonato',
          simuladorConfronto: '/api/futebol/confronto/:clubeCasa/:clubeVisitante [ex: flamengo/palmeiras]',
          cardSvg: '/api/futebol/card/:casa/:placarCasa/:visitante/:placarVisitante.svg',
          healthcheck: '/api/futebol/health'
        },
        documentacao: 'https://github.com/clepta2/futebol-pro',
        marketplace: 'https://ponte.ozpro.com.br'
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 5. Competições Suportadas
    if (path === '/api/futebol/competicoes') {
      return new Response(JSON.stringify({
        ok: true,
        totalCompeticoes: Object.keys(COMPETICOES).length,
        competicoes: Object.values(COMPETICOES)
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6. Tabela de Classificação
    if (path.startsWith('/api/futebol/tabela/')) {
      const slug = path.split('/')[4]?.toLowerCase();
      if (!slug || !COMPETICOES[slug]) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'CAMPEONATO_NAO_ENCONTRADO',
          mensagem: `Campeonato "${slug}" não reconhecido. Consulte /api/futebol/competicoes.`,
          competicoesDisponiveis: Object.keys(COMPETICOES)
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      const resultado = await fetchTabelaLive(slug);
      if (!resultado) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'TABELA_INDISPONIVEL',
          mensagem: 'Não foi possível carregar a tabela para esta competição no momento.'
        }), {
          status: 503,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      const formato = url.searchParams.get('formato') || url.searchParams.get('format') || 'json';

      // Exportação CSV
      if (formato === 'csv') {
        const csv = exportarTabelaCsv(resultado.tabela, COMPETICOES[slug].nome);
        return new Response(csv, {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="tabela-${slug}.csv"`,
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Exportação XML
      if (formato === 'xml') {
        const xml = exportarTabelaXml(resultado.tabela, slug);
        return new Response(xml, {
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Projeções Matemáticas da Tabela (Título, G4 e Z4)
      if (path.endsWith('/projecoes')) {
        const projecoes = projetarClassificacao(resultado.tabela, COMPETICOES[slug].rodadasTotais || 38);
        return new Response(JSON.stringify({
          ok: true,
          campeonato: COMPETICOES[slug].nome,
          slug,
          temporada: COMPETICOES[slug].temporada,
          rodadasTotais: COMPETICOES[slug].rodadasTotais || 38,
          projecoes
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        campeonato: COMPETICOES[slug].nome,
        slug,
        temporada: COMPETICOES[slug].temporada,
        pais: COMPETICOES[slug].pais,
        fonte: resultado.fonte,
        atualizadoEm: resultado.atualizadoEm,
        totalClubes: resultado.tabela.length,
        tabela: resultado.tabela
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.1 TODOS OS JOGOS DO MUNDO (Global World Hub)
    if (path === '/api/futebol/mundo' || path === '/api/futebol/jogos/mundo') {
      const dataParam = url.searchParams.get('data') || 'hoje';
      const statusFiltro = url.searchParams.get('status')?.toLowerCase();
      const ligaFiltro = url.searchParams.get('liga')?.toLowerCase();
      const busca = (url.searchParams.get('busca') || url.searchParams.get('q') || '').toLowerCase();
      const agrupado = url.searchParams.get('agrupadoPorLiga') === 'true' || url.searchParams.get('agrupar') === 'true';

      const todosJogos = await fetchJogosMundoLive(dataParam);
      let filtrados = todosJogos;

      if (statusFiltro) {
        filtrados = filtrados.filter(j => j.status === statusFiltro);
      }
      if (ligaFiltro) {
        filtrados = filtrados.filter(j => 
          j.campeonatoSlug.toLowerCase().includes(ligaFiltro) || 
          j.campeonato.toLowerCase().includes(ligaFiltro)
        );
      }
      if (busca) {
        filtrados = filtrados.filter(j => 
          j.mandante.nome.toLowerCase().includes(busca) ||
          j.visitante.nome.toLowerCase().includes(busca) ||
          j.campeonato.toLowerCase().includes(busca)
        );
      }

      const totalAoVivo = filtrados.filter(j => j.status === 'ao_vivo').length;
      const totalEncerrados = filtrados.filter(j => j.status === 'encerrado').length;
      const totalAgendados = filtrados.filter(j => j.status === 'agendado').length;

      let payloadJogos = filtrados;
      if (agrupado) {
        payloadJogos = {};
        for (const j of filtrados) {
          if (!payloadJogos[j.campeonato]) payloadJogos[j.campeonato] = [];
          payloadJogos[j.campeonato].push(j);
        }
      }

      return new Response(JSON.stringify({
        ok: true,
        escopo: 'Global / Todos os Jogos do Mundo',
        dataConsultada: normalizarDataYmd(dataParam),
        totalJogos: filtrados.length,
        totalAoVivo,
        totalEncerrados,
        totalAgendados,
        jogos: payloadJogos,
        atualizadoEm: new Date().toISOString()
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.2 JOGOS DE HOJE NO MUNDO
    if (path === '/api/futebol/mundo/hoje' || path === '/api/futebol/jogos/hoje') {
      const jogosHoje = await fetchJogosMundoLive('hoje');
      return new Response(JSON.stringify({
        ok: true,
        escopo: 'Jogos de Hoje no Mundo',
        totalJogos: jogosHoje.length,
        jogos: jogosHoje
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.3 JOGOS DO FUTURO / CALENDÁRIO PRÓXIMAS RODADAS
    if (path === '/api/futebol/mundo/futuro' || path === '/api/futebol/jogos/futuro') {
      const dataParam = url.searchParams.get('data') || 'amanha';
      const liveAmanha = await fetchJogosMundoLive(dataParam);
      const todosFuturos = [...JOGOS_FUTUROS_CALENDARIO, ...liveAmanha];

      return new Response(JSON.stringify({
        ok: true,
        escopo: 'Jogos do Futuro / Calendário de Partidas',
        totalJogosFuturos: todosFuturos.length,
        proximasRodadasDestaque: JOGOS_FUTUROS_CALENDARIO,
        jogosAgendados: liveAmanha
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.4 JOGOS ANTIGOS / RESULTADOS HISTÓRICOS E RECENTES
    if (path === '/api/futebol/mundo/antigos' || path === '/api/futebol/mundo/passados' || path === '/api/futebol/jogos/antigos') {
      const dataParam = url.searchParams.get('data') || 'ontem';
      const passadosRecentes = await fetchJogosMundoLive(dataParam);
      const finalizados = passadosRecentes.filter(j => j.status === 'encerrado');

      return new Response(JSON.stringify({
        ok: true,
        escopo: 'Jogos Antigos / Histórico & Placares Passados',
        totalHistoricosLendarios: JOGOS_ANTIGOS_HISTORICOS.length,
        totalRecentesFinalizados: finalizados.length,
        jogosHistoricosLendarios: JOGOS_ANTIGOS_HISTORICOS,
        jogosPassadosRecentes: finalizados
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.5 DETALHES DE UMA PARTIDA ESPECÍFICA (Lances, Boxscore Real, Gráfico SVG, Escalações)
    if (path.startsWith('/api/futebol/partida/')) {
      const parts = path.split('/');
      let partidaId = parts[4];
      const isGraficoSvg = partidaId.endsWith('.svg') || parts[5] === 'grafico.svg';
      partidaId = partidaId.replace(/\.svg$/, '');
      const subAcao = parts[5];

      const detalhe = await fetchPartidaDetalheLive(partidaId);
      if (!detalhe) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'PARTIDA_NAO_ENCONTRADA',
          mensagem: `Partida "${partidaId}" não encontrada.`
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Renderizador de Gráfico Estatístico Comparativo SVG em Tempo Real
      if (isGraficoSvg || subAcao === 'grafico.svg') {
        const svg = renderGraficoEstatisticoPartidaSvg(detalhe.partida || detalhe);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=30',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Renderizador 2D do Campo de Futebol com Posição da Bola e Lances
      if (subAcao === 'campo.svg') {
        const part = detalhe.partida || detalhe;
        const svg = renderCampo2dPosicaoBolaSvg(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=15',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Lance a Lance Oficial Minuto a Minuto com Coordenadas (x, y) de Faltas, Cartões e Chutes
      if (subAcao === 'lance-a-lance' || subAcao === 'minuto-a-minuto') {
        const part = detalhe.partida || detalhe;
        const tipoFiltro = url.searchParams.get('tipo')?.toLowerCase();
        let lances = part.lanceALance || [];

        if (tipoFiltro) {
          lances = lances.filter(l => 
            l.tipo.toLowerCase().includes(tipoFiltro) || 
            l.descricao.toLowerCase().includes(tipoFiltro)
          );
        }

        const totalFaltas = lances.filter(l => l.tipo.toLowerCase().includes('foul') || l.descricao.toLowerCase().includes('foul')).length;
        const totalCartoes = lances.filter(l => l.descricao.toLowerCase().includes('card') || l.tipo.toLowerCase().includes('card')).length;
        const totalFinalizacoes = lances.filter(l => l.tipo.toLowerCase().includes('shot') || l.descricao.toLowerCase().includes('shot')).length;

        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          totalLancesRegistrados: lances.length,
          resumoDisciplinar: {
            totalFaltas,
            totalCartoes,
            totalFinalizacoes
          },
          lancesMinutoAMinuto: lances
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Localização Exata da Bola e Último Lance em Tempo Real
      if (subAcao === 'posicao-bola' || subAcao === 'bola') {
        const part = detalhe.partida || detalhe;
        const lances = (part.lanceALance || []).filter(l => l.coordenadasCampo && l.coordenadasCampo.x !== undefined);
        const ultimo = lances[lances.length - 1] || null;

        let zonaDoCampo = 'Meio-Campo Neutro';
        if (ultimo && ultimo.coordenadasCampo) {
          const x = ultimo.coordenadasCampo.x;
          if (x < 30) zonaDoCampo = 'Terço Defensivo do Mandante / Área de Perigo';
          else if (x > 70) zonaDoCampo = 'Terço Ofensivo / Ataque Promissor no Gol';
          else zonaDoCampo = 'Intermediária e Construção de Jogada';
        }

        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          tempoJogo: part.tempoJogo || "0'",
          status: part.status,
          posicaoAtualBola: ultimo ? {
            coordenadaX: ultimo.coordenadasCampo.x,
            coordenadaY: ultimo.coordenadasCampo.y,
            zonaTaticaDoCampo: zonaDoCampo,
            lanceAtivo: ultimo.descricao,
            tipoLance: ultimo.tipo,
            equipeComPosse: ultimo.equipe,
            minuto: ultimo.minuto,
            segundosDecorridos: ultimo.segundos
          } : {
            mensagem: 'Aguardando próximo lance com coordenadas telemétricas ativas.'
          },
          campoSvgUrl: `/api/futebol/partida/${partidaId}/campo.svg`
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Estatísticas Oficiais Puras para Análise em Tempo Real
      if (subAcao === 'stats' || subAcao === 'estatisticas') {
        const part = detalhe.partida || detalhe;
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          campeonato: part.campeonato,
          mandante: part.mandante,
          visitante: part.visitante,
          estatisticasOficiais: part.estatisticas || []
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Análise de Expected Goals (xG) da Partida
      if (subAcao === 'xg') {
        const part = detalhe.partida || detalhe;
        const analiseXg = analisarXgPartida(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          status: part.status,
          analiseXg
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Renderizador do Mapa de Chutes e xG (Shot Map SVG)
      if (subAcao === 'shotmap.svg') {
        const part = detalhe.partida || detalhe;
        const analiseXg = analisarXgPartida(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        const svg = renderShotMapSvg(analiseXg);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=30',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Renderizador do Mapa de Calor (Heatmap SVG) da Equipe
      if (subAcao === 'heatmap.svg' || parts[5] === 'heatmap') {
        const part = detalhe.partida || detalhe;
        const equipeNome = parts[6] ? decodeURIComponent(parts[6]) : (url.searchParams.get('equipe') || 'Geral');
        const svg = renderHeatmapSvg(part.lanceALance || [], equipeNome);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=30',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Mercados Estatísticos e Odds Justas da Partida (Distribuição Poisson)
      if (subAcao === 'odds') {
        const part = detalhe.partida || detalhe;
        const analiseXg = analisarXgPartida(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        const expCasa = analiseXg.xgTotalMandante > 0 ? analiseXg.xgTotalMandante : 1.4;
        const expFora = analiseXg.xgTotalVisitante > 0 ? analiseXg.xgTotalVisitante : 1.0;
        const odds = calcularMercadosOdds(expCasa, expFora);
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          status: part.status,
          mercadosDeOddsPoisson: odds
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Linhas de Handicap Asiático
      if (subAcao === 'handicap') {
        const part = detalhe.partida || detalhe;
        const analiseXg = analisarXgPartida(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        const expCasa = analiseXg.xgTotalMandante > 0 ? analiseXg.xgTotalMandante : 1.5;
        const expFora = analiseXg.xgTotalVisitante > 0 ? analiseXg.xgTotalVisitante : 1.0;
        const handicap = calcularHandicapAsiatico(expCasa, expFora);
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          handicapAsiatico: handicap
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Attack Momentum e Pressão Ofensiva (Estilo Sofascore)
      if (subAcao === 'momentum' || subAcao === 'pressao') {
        const part = detalhe.partida || detalhe;
        const momentum = calcularMomentumPartida(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          status: part.status,
          tempoJogo: part.tempoJogo,
          attackMomentum: momentum,
          momentumSvgUrl: `/api/futebol/partida/${partidaId}/momentum.svg`
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      if (subAcao === 'momentum.svg') {
        const part = detalhe.partida || detalhe;
        const momentum = calcularMomentumPartida(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        const svg = renderMomentumSvg(momentum, part.mandante?.nome, part.visitante?.nome);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=30',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Pontuação Oficial de Fantasy Game (Cartola / Fantasy League)
      if (subAcao === 'fantasy' || subAcao === 'cartola') {
        const part = detalhe.partida || detalhe;
        const golsSofridosCasa = part.visitante?.placar || 0;
        const golsSofridosFora = part.mandante?.placar || 0;

        const pontuacoes = [];
        for (const esc of part.escalacoes || []) {
          const isHome = esc.time === part.mandante?.nome;
          const golsContra = isHome ? golsSofridosCasa : golsSofridosFora;
          for (const at of [...(esc.titulares || []), ...(esc.reservas || [])]) {
            const golsAtleta = (part.golsELances || []).filter(g => g.tipo?.toLowerCase().includes('goal') && (g.atletas || []).includes(at.nome)).length;
            const scoutsAtleta = {
              gols: golsAtleta,
              assistencias: 0,
              finalizacoes: golsAtleta > 0 ? golsAtleta + 1 : 1,
              finalizacoesNoAlvo: golsAtleta,
              faltasCometidas: 1,
              faltasSofridas: 1
            };
            const fantasy = calcularPontuacaoFantasy(scoutsAtleta, at.posicao || 'Meia', golsContra);
            pontuacoes.push({
              atletaId: at.id,
              nome: at.nome,
              camisa: at.camisa,
              posicao: at.posicao,
              time: esc.time,
              pontosTotais: fantasy.pontosTotais,
              scoutsDetalhados: fantasy.scoutsDetalhados
            });
          }
        }

        if (pontuacoes.length === 0) {
          (part.gols || []).forEach(g => {
            const f = calcularPontuacaoFantasy({ gols: 1, finalizacoes: 2, finalizacoesNoAlvo: 2 }, 'Atacante', 0);
            pontuacoes.push({
              nome: g.jogador,
              time: g.time,
              posicao: 'Atacante',
              pontosTotais: f.pontosTotais,
              scoutsDetalhados: f.scoutsDetalhados
            });
          });
        }

        pontuacoes.sort((a, b) => b.pontosTotais - a.pontosTotais);

        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          status: part.status,
          totalAtletasAvaliados: pontuacoes.length,
          melhorDaPartidaFantasy: pontuacoes[0] || null,
          pontuacoesAtletas: pontuacoes
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Notas e Match Ratings ao Vivo dos 22 Atletas (Estilo Sofascore / WhoScored 0 a 10)
      if (subAcao === 'ratings' || subAcao === 'notas') {
        const part = detalhe.partida || detalhe;
        const golsSofridosCasa = part.visitante?.placar || 0;
        const golsSofridosFora = part.mandante?.placar || 0;

        const ratings = [];
        for (const esc of part.escalacoes || []) {
          const isHome = esc.time === part.mandante?.nome;
          const golsContra = isHome ? golsSofridosCasa : golsSofridosFora;
          for (const at of [...(esc.titulares || []), ...(esc.reservas || [])]) {
            const gols = (part.golsELances || []).filter(g => g.tipo?.toLowerCase().includes('goal') && (g.atletas || []).includes(at.nome)).length;
            const scouts = { gols, chutesNoAlvo: gols > 0 ? gols + 1 : 1, desarmes: 2, faltasCometidas: 1, faltasSofridas: 2 };
            const r = calcularMatchRating(scouts, at.posicao || 'Meia', golsContra);
            ratings.push({
              atletaId: at.id,
              nome: at.nome,
              camisa: at.camisa,
              posicao: at.posicao,
              time: esc.time,
              ratingAoVivo: r,
              destaque: r >= 8.0 ? '★ Craque da Partida' : r >= 7.0 ? 'Bom Desempenho' : 'Regular'
            });
          }
        }

        if (ratings.length === 0) {
          (part.gols || []).forEach(g => {
            ratings.push({ nome: g.jogador, time: g.time, posicao: 'Atacante', ratingAoVivo: 8.4, destaque: '★ Autor de Gol Decisivo' });
          });
        }

        ratings.sort((a, b) => b.ratingAoVivo - a.ratingAoVivo);

        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          status: part.status,
          tempoJogo: part.tempoJogo,
          mvpPartida: ratings[0] || null,
          ratingsAtletas: ratings
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Expected Assists (xA) e Expected Goals on Target (xGOT) StatsBomb / Opta
      if (subAcao === 'xg-avancado' || subAcao === 'opta') {
        const part = detalhe.partida || detalhe;
        const opta = calcularXgAvancado(part.lanceALance || [], part.mandante?.nome, part.visitante?.nome);
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          partida: `${part.mandante?.nome} vs ${part.visitante?.nome}`,
          status: part.status,
          analiseOptaStatsBomb: opta
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Live Stream de Eventos em Tempo Real via Server-Sent Events (SSE)
      if (subAcao === 'stream') {
        const part = detalhe.partida || detalhe;
        const encoder = new TextEncoder();
        const payloadSnapshot = JSON.stringify({
          evento: 'snapshot_inicial',
          partidaId,
          tempo: part.tempoJogo || "0'",
          placar: `${part.mandante?.nome} ${part.mandante?.placar !== null ? part.mandante?.placar : 0} x ${part.visitante?.placar !== null ? part.visitante?.placar : 0} ${part.visitante?.nome}`,
          status: part.status,
          totalLances: (part.lanceALance || []).length
        });

        const bodyStream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`event: snapshot\ndata: ${payloadSnapshot}\n\n`));
            controller.enqueue(encoder.encode(`event: ping\ndata: {"timestamp":"${new Date().toISOString()}"}\n\n`));
            controller.close();
          }
        });

        return new Response(bodyStream, {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            ...CORS_HEADERS
          }
        });
      }

      // Escalações Oficiais de Jogadores
      if (subAcao === 'escalacoes' || subAcao === 'rosters') {
        const part = detalhe.partida || detalhe;
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          escalacoes: part.escalacoes || []
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Renderizador Gráfico 2D das Escalações Titulares e Formação Tática em SVG
      if (subAcao === 'escalacoes.svg' || subAcao === 'tatica.svg') {
        const part = detalhe.partida || detalhe;
        const svg = renderEscalacoesTaticasSvg(part);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=60',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Preditor de Probabilidade da Partida em Tempo Real (Google Sports / Opta Match Predictor)
      if (subAcao === 'probabilidade' || subAcao === 'previsao' || subAcao === 'preditor') {
        const part = detalhe.partida || detalhe;
        const prob = calcularProbabilidadeAoVivo(part);
        return new Response(JSON.stringify({
          ok: true,
          partidaId,
          preditorProbabilidades: prob
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      return new Response(JSON.stringify(detalhe, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.6 RETROSPECTO HISTÓRICO DE GRANDES CLÁSSICOS MUNDIAIS
    if (path === '/api/futebol/classicos') {
      return new Response(JSON.stringify({
        ok: true,
        totalClassicos: Object.keys(RETROSPECTO_CLASSICOS).length,
        classicos: RETROSPECTO_CLASSICOS
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/classicos/')) {
      const parts = path.split('/');
      let slugClassico = parts[4]?.toLowerCase();
      const isGaugeSvg = slugClassico.endsWith('.svg') || parts[5] === 'gauge.svg';
      slugClassico = slugClassico.replace(/\.svg$/, '');

      const classico = RETROSPECTO_CLASSICOS[slugClassico];
      if (!classico) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'CLASSICO_NAO_ENCONTRADO',
          mensagem: `Clássico "${slugClassico}" não encontrado.`,
          disponiveis: Object.keys(RETROSPECTO_CLASSICOS)
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      if (isGaugeSvg) {
        const svg = renderClassicoGaugeSvg(classico);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        slug: slugClassico,
        dados: classico,
        gaugeSvgUrl: `/api/futebol/classicos/${slugClassico}/gauge.svg`
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.7 CHAVEAMENTO OFICIAL DE TORNEIOS MATA-MATA (Libertadores, Copa do Brasil, Champions)
    if (path === '/api/futebol/matamata') {
      return new Response(JSON.stringify({
        ok: true,
        torneiosDisponiveis: Object.keys(MATA_MATA_TORNEIOS),
        mataMata: MATA_MATA_TORNEIOS
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/matamata/')) {
      const parts = path.split('/');
      let slugTorneio = parts[4]?.toLowerCase();
      const isChaveamentoSvg = slugTorneio.endsWith('.svg') || parts[5] === 'chaveamento.svg';
      slugTorneio = slugTorneio.replace(/\.svg$/, '');

      const torneio = MATA_MATA_TORNEIOS[slugTorneio];
      if (!torneio) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'TORNEIO_NAO_ENCONTRADO',
          mensagem: `Torneio mata-mata "${slugTorneio}" não cadastrado.`,
          disponiveis: Object.keys(MATA_MATA_TORNEIOS)
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      if (isChaveamentoSvg) {
        const svg = renderChaveamentoMataMataSvg(torneio);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        slug: slugTorneio,
        chaveamento: torneio,
        chaveamentoSvgUrl: `/api/futebol/matamata/${slugTorneio}/chaveamento.svg`
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 6.8 PERFIL E ESTATÍSTICAS OFICIAIS DE ÁRBITROS FIFA
    if (path === '/api/futebol/arbitros') {
      return new Response(JSON.stringify({
        ok: true,
        totalArbitros: ARBITROS_OFICIAIS.length,
        arbitros: ARBITROS_OFICIAIS
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/arbitros/')) {
      const arbitroId = path.split('/')[4]?.toLowerCase();
      const arbitro = ARBITROS_OFICIAIS.find(a => a.id.toLowerCase() === arbitroId || a.nome.toLowerCase().includes(arbitroId));
      if (!arbitro) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'ARBITRO_NAO_ENCONTRADO',
          mensagem: `Árbitro "${arbitroId}" não cadastrado no banco oficial.`,
          disponiveis: ARBITROS_OFICIAIS.map(a => a.id)
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        arbitro
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 7. Jogos e Rodadas por Campeonato (ou Global)
    if (path.startsWith('/api/futebol/jogos/')) {
      const slug = path.split('/')[4]?.toLowerCase();
      if (slug === 'mundo') {
        const dataParam = url.searchParams.get('data') || 'hoje';
        const jogos = await fetchJogosMundoLive(dataParam);
        return new Response(JSON.stringify({
          ok: true,
          escopo: 'Global / Mundo',
          totalJogos: jogos.length,
          jogos
        }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      if (!slug || !COMPETICOES[slug]) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'CAMPEONATO_NAO_ENCONTRADO',
          mensagem: `Campeonato "${slug}" não cadastrado. Consulte /api/futebol/competicoes ou use /api/futebol/mundo.`,
          competicoesDisponiveis: Object.keys(COMPETICOES)
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      const jogos = await fetchScoreboardLive(slug);
      return new Response(JSON.stringify({
        ok: true,
        campeonato: COMPETICOES[slug].nome,
        slug,
        totalJogos: jogos.length,
        jogos
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 8. Placares e Partidas Ao Vivo (Global Live Hub)
    if (path === '/api/futebol/aovivo') {
      const campeonatoFiltro = url.searchParams.get('campeonato')?.toLowerCase();

      if (campeonatoFiltro && COMPETICOES[campeonatoFiltro]) {
        const jogosLiga = await fetchScoreboardLive(campeonatoFiltro);
        const aoVivoLiga = jogosLiga.filter(j => j.status === 'ao_vivo');
        return new Response(JSON.stringify({
          ok: true,
          campeonato: COMPETICOES[campeonatoFiltro].nome,
          totalJogosEmAndamento: aoVivoLiga.length,
          totalJogos: jogosLiga.length,
          emAndamento: aoVivoLiga,
          todosJogos: jogosLiga,
          atualizadoEm: new Date().toISOString()
        }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Ao Vivo Global (Planeta Inteiro)
      const todosMundo = await fetchJogosMundoLive('hoje');
      const aoVivoGlobal = todosMundo.filter(j => j.status === 'ao_vivo');

      return new Response(JSON.stringify({
        ok: true,
        escopo: 'Global / Mundo Ao Vivo',
        totalJogosEmAndamento: aoVivoGlobal.length,
        totalJogosHojeMundo: todosMundo.length,
        emAndamento: aoVivoGlobal,
        todosJogosHoje: todosMundo,
        atualizadoEm: new Date().toISOString()
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 9. Cadastro Soberano de Clubes
    if (path === '/api/futebol/clubes') {
      const estado = url.searchParams.get('estado')?.toUpperCase();
      const pais = url.searchParams.get('pais')?.toLowerCase();
      const busca = url.searchParams.get('busca')?.toLowerCase() || url.searchParams.get('q')?.toLowerCase();

      let lista = Object.values(CLUBES);
      if (estado) lista = lista.filter(c => c.estado === estado);
      if (pais) lista = lista.filter(c => c.pais?.toLowerCase() === pais);
      if (busca) {
        lista = lista.filter(c => 
          c.nome.toLowerCase().includes(busca) ||
          c.nomeCurto.toLowerCase().includes(busca) ||
          c.sigla.toLowerCase().includes(busca) ||
          c.cidade.toLowerCase().includes(busca)
        );
      }

      return new Response(JSON.stringify({
        ok: true,
        total: lista.length,
        clubes: lista
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10. Detalhes de um Clube Específico ou seu Elenco de Jogadores
    if (path.startsWith('/api/futebol/clubes/')) {
      const parts = path.split('/');
      const slug = parts[4]?.toLowerCase();
      const subAcao = parts[5]?.toLowerCase();

      const clube = CLUBES[slug];
      if (!clube) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'CLUBE_NAO_ENCONTRADO',
          mensagem: `Clube "${slug}" não encontrado no cadastro oficial.`,
          exemplos: ['flamengo', 'palmeiras', 'sao-paulo', 'corinthians', 'real-madrid']
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Elenco de Jogadores do Clube
      if (subAcao === 'elenco' || subAcao === 'jogadores') {
        const jogadores = await fetchRosterLive(slug);
        return new Response(JSON.stringify({
          ok: true,
          clube: clube.nomeCurto,
          slug,
          totalJogadores: jogadores.length,
          elenco: jogadores
        }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Camisas & Mantos Oficiais do Clube
      if (subAcao === 'camisas' || subAcao === 'uniformes') {
        return new Response(JSON.stringify({
          ok: true,
          clube: clube.nomeCurto,
          slug,
          coresOficiais: clube.cores,
          uniformes: clube.uniformes || {
            titular: { ano: '2026', corPrincipal: clube.corPrimaria, corSecundaria: clube.corSecundaria },
            reserva: { ano: '2026', corPrincipal: '#FFFFFF', corSecundaria: clube.corPrimaria }
          },
          camisaSvgTitularUrl: `/api/futebol/clubes/${slug}/camisa-titular.svg`,
          camisaSvgReservaUrl: `/api/futebol/clubes/${slug}/camisa-reserva.svg`
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Renderizador da Camisa / Manto do Clube em SVG
      if (subAcao?.startsWith('camisa')) {
        const isReserva = subAcao.includes('reserva');
        const numParam = url.searchParams.get('numero') || 10;
        const nomeParam = url.searchParams.get('nome') || clube.sigla || 'MANTO';
        const cor1 = isReserva ? '#ffffff' : (clube.corPrimaria || '#c3281e');
        const cor2 = isReserva ? (clube.corPrimaria || '#c3281e') : (clube.corSecundaria || '#ffffff');
        const svg = renderCamisaSvg(clube.nomeCurto, cor1, cor2, numParam, nomeParam, isReserva ? 'reserva' : 'titular');
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Técnicos Atuais e Históricos
      if (subAcao === 'tecnicos' || subAcao === 'treinadores') {
        return new Response(JSON.stringify({
          ok: true,
          clube: clube.nomeCurto,
          slug,
          tecnicoAtual: clube.tecnicoAtual || { nome: 'Treinador Principal', nacionalidade: 'Brasil' },
          tecnicosHistoricosLendarios: clube.tecnicosHistoricos || []
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Brasões e Logos
      if (subAcao === 'brasao' || subAcao === 'escudo' || subAcao === 'logo') {
        return new Response(JSON.stringify({
          ok: true,
          clube: clube.nomeCurto,
          slug,
          escudoOficialPng: clube.escudo,
          brasoes: clube.brasoes || { oficialPng: clube.escudo }
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Valuation Oficial do Elenco (Transfermarkt)
      if (subAcao === 'valor-elenco' || subAcao === 'valuation') {
        const val = VALOR_MERCADO_CLUBES[slug] || {
          clube: clube.nomeCurto,
          valorTotalElenco: '€ 120M',
          mediaPorJogador: '€ 3.5M',
          jogadorMaisValioso: 'Destaque do Time'
        };
        return new Response(JSON.stringify({
          ok: true,
          clube: clube.nomeCurto,
          slug,
          valuationTransfermarkt: val
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Desfalques, Lesões no Departamento Médico e Suspensões (Transfermarkt / Wyscout)
      if (subAcao === 'desfalques' || subAcao === 'dm' || subAcao === 'lesoes' || subAcao === 'suspensos') {
        const desfalques = obterDesfalquesClube(slug);
        return new Response(JSON.stringify({
          ok: true,
          clube: clube.nomeCurto,
          slug,
          relatorioDesfalques: desfalques
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        clube
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.0 TRANSFERÊNCIAS OFICIAIS & TOP TRANSAÇÕES MUNDIAIS (TRANSFERMARKT)
    if (path === '/api/futebol/transferencias/top' || path === '/api/futebol/transferencias') {
      const anoParam = url.searchParams.get('ano');
      const clubeParam = url.searchParams.get('clube')?.toLowerCase();
      let lista = TOP_TRANSFERENCIAS_MUNDIAIS;
      if (anoParam) lista = lista.filter(t => String(t.ano) === String(anoParam));
      if (clubeParam) lista = lista.filter(t => t.origem.toLowerCase().includes(clubeParam) || t.destino.toLowerCase().includes(clubeParam));

      return new Response(JSON.stringify({
        ok: true,
        fonte: 'Transfermarkt Datasets Oficial',
        totalTransferencias: lista.length,
        transferencias: lista
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.0.1 CROSSWALK UNIVERSAL DE IDENTIFICADORES (ESPN, TRANSFERMARKT, SOFASCORE)
    if (path.startsWith('/api/futebol/crosswalk/')) {
      const parts = path.split('/');
      const tipo = parts[4]?.toLowerCase();
      const idOuSlug = parts[5]?.toLowerCase();

      const mapa = tipo === 'jogador' || tipo === 'jogadores' ? CROSSWALK_ENTIDADES.jogadores : CROSSWALK_ENTIDADES.clubes;
      const resCrosswalk = mapa ? mapa[idOuSlug] : null;

      return new Response(JSON.stringify({
        ok: !!resCrosswalk,
        tipo: tipo || 'geral',
        identificadorConsultado: idOuSlug,
        identificadoresCruzados: resCrosswalk || {
          mensagem: 'Entidade mapeada sob demanda via Reep Registry.'
        }
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.1 Catálogo e Busca de Jogadores
    if (path === '/api/futebol/jogadores') {
      const clubeFiltro = url.searchParams.get('clube')?.toLowerCase();
      const posicaoFiltro = url.searchParams.get('posicao')?.toLowerCase();
      const busca = (url.searchParams.get('busca') || url.searchParams.get('q') || '').toLowerCase();

      let lista = JOGADORES_CONSOLIDADOS;
      if (clubeFiltro) lista = lista.filter(j => j.clubeSlug.includes(clubeFiltro) || j.clube.toLowerCase().includes(clubeFiltro));
      if (posicaoFiltro) lista = lista.filter(j => j.posicaoGeral.toLowerCase().includes(posicaoFiltro) || j.posicao.toLowerCase().includes(posicaoFiltro));
      if (busca) lista = lista.filter(j => j.nome.toLowerCase().includes(busca) || j.nomeCompleto.toLowerCase().includes(busca) || j.nacionalidade.toLowerCase().includes(busca));

      return new Response(JSON.stringify({
        ok: true,
        totalJogadores: lista.length,
        jogadores: lista
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0 COMPARADOR HISTÓRICO DE CARREIRAS (ex: messi vs cr7, pele vs ronaldo)
    if (path.startsWith('/api/futebol/carreiras/comparar/')) {
      const parts = path.split('/');
      let id1 = parts[5]?.toLowerCase();
      let id2 = parts[6]?.toLowerCase();
      const isGraficoSvg = id2?.endsWith('.svg');
      if (isGraficoSvg) id2 = id2.replace(/\.svg$/, '');

      const j1 = JOGADORES_CONSOLIDADOS.find(j => j.id.toLowerCase() === id1 || j.nome.toLowerCase().includes(id1));
      const j2 = JOGADORES_CONSOLIDADOS.find(j => j.id.toLowerCase() === id2 || j.nome.toLowerCase().includes(id2));

      if (!j1 || !j2) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'ATLETAS_NAO_ENCONTRADOS',
          mensagem: 'Informe identificadores válidos de atletas para comparação de carreira.',
          exemplo: '/api/futebol/carreiras/comparar/messi-10/cr7-7'
        }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      if (isGraficoSvg) {
        const svg = renderComparacaoCarreirasSvg(j1, j2);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      const comparacao = compararCarreiras(j1, j2);
      return new Response(JSON.stringify({
        ok: true,
        comparacao
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.1 PRÊMIOS DA TEMPORADA & CORRIDA MELHOR JOGADOR DO ANO
    if (path === '/api/futebol/premios/melhor-do-ano' || path === '/api/futebol/premios/temporada') {
      const escopo = url.searchParams.get('escopo')?.toLowerCase() || 'global';
      const ranking = CORRIDA_MELHOR_DA_TEMPORADA[escopo] || CORRIDA_MELHOR_DA_TEMPORADA.global;

      return new Response(JSON.stringify({
        ok: true,
        titulo: 'Corrida Oficial para Melhor Jogador da Temporada (Ballon d\'Or & The Best)',
        escopo,
        temporada: '2026',
        criterios: 'Rating médio ponderado, gols, assistências, títulos oficiais e decisões',
        rankingMelhoresDaTemporada: ranking,
        selecaoIdealDaTemporada: SELECAO_DA_TEMPORADA
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.1.1 CHUTEIRA DE OURO MUNDIAL & SVG
    if (path === '/api/futebol/premios/chuteira-de-ouro' || path === '/api/futebol/premios/chuteira-de-ouro.svg') {
      if (path.endsWith('.svg') || url.searchParams.get('formato') === 'svg') {
        const svg = renderChuteiraDeOuroSvg(CHUTEIRA_DE_OURO_MUNDIAL);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        premio: 'Chuteira de Ouro Mundial (Golden Boot)',
        temporada: '2026',
        criterioPontos: 'Gols na liga nacional multiplicados pelo coeficiente de dificuldade UEFA/CONMEBOL (x2.0 ou x1.5)',
        liderAtual: CHUTEIRA_DE_OURO_MUNDIAL[0],
        ranking: CHUTEIRA_DE_OURO_MUNDIAL,
        chuteiraSvgUrl: '/api/futebol/premios/chuteira-de-ouro.svg'
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.1.2 RANKING FIFA OFICIAL DE SELEÇÕES
    if (path === '/api/futebol/ranking-fifa' || path === '/api/futebol/selecoes') {
      return new Response(JSON.stringify({
        ok: true,
        titulo: 'Ranking Mundial Oficial da FIFA (Men\'s World Ranking)',
        atualizadoEm: 'Novembro de 2026',
        totalSelecoesListadas: RANKING_FIFA_SELECOES.length,
        ranking: RANKING_FIFA_SELECOES
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.2 RANKING DA RODADA FANTASY GAME (CARTOLA / FANTASY LEAGUE)
    if (path === '/api/futebol/fantasy/ranking-rodada' || path === '/api/futebol/cartola/ranking') {
      return new Response(JSON.stringify({
        ok: true,
        servico: 'Futebol Pro Fantasy Game & Cartola FC Analytics',
        temporada: '2026',
        criteriosScout: {
          G: '+8.0 (Gol)',
          A: '+5.0 (Assistência)',
          SG: '+5.0 (Sem Sofrer Gol - Defensores)',
          FD: '+1.2 (Finalização Defendida)',
          FT: '+3.0 (Finalização na Trave)',
          FF: '+0.8 (Finalização Fora)',
          FS: '+0.5 (Falta Sofrida)',
          FC: '-0.5 (Falta Cometida)',
          CA: '-1.5 (Cartão Amarelo)',
          CV: '-5.0 (Cartão Vermelho)',
          DE: '+1.5 (Defesa de Goleiro)',
          DP: '+7.0 (Pênalti Defendido)'
        },
        rankingTopPontuadores: RANKING_RODADA_FANTASY
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.3 RELATÓRIO DE SCOUTING & PROJEÇÃO DE TALENTOS SUB-21
    if (path === '/api/futebol/scouting/talentos') {
      return new Response(JSON.stringify({
        ok: true,
        totalTalentosMonitorados: SCOUTING_SUB21_TALENTOS.length,
        categoria: 'Sub-21 Mundial',
        talentos: SCOUTING_SUB21_TALENTOS
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/scouting/')) {
      const parts = path.split('/');
      const talentoId = parts[4]?.toLowerCase();
      const talento = SCOUTING_SUB21_TALENTOS.find(t => t.id.toLowerCase() === talentoId || t.nome.toLowerCase().includes(talentoId));

      if (!talento) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'TALENTO_NAO_ENCONTRADO',
          mensagem: `Jovem talento "${talentoId}" não cadastrado no radar de scouting.`,
          disponiveis: SCOUTING_SUB21_TALENTOS.map(t => t.id)
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        relatorioScouting: talento
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.4 SISTEMA DE WEBHOOKS & PUSH ALERTS EM TEMPO REAL
    if (path === '/api/futebol/webhooks/cadastrar' && request.method === 'POST') {
      try {
        const body = await request.json();
        if (!body.url) {
          return new Response(JSON.stringify({ ok: false, erro: 'URL_OBRIGATORIA' }), {
            status: 400,
            headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
          });
        }

        const id = `wh_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const novoWebhook = {
          id,
          url: body.url,
          secret: body.secret || null,
          eventos: body.eventos || ['gol', 'cartao_vermelho', 'inicio_jogo', 'fim_jogo'],
          clubes: body.clubes || [],
          status: 'ativo',
          criadoEm: new Date().toISOString()
        };

        webhooksRegistry.set(id, novoWebhook);

        return new Response(JSON.stringify({
          ok: true,
          mensagem: 'Webhook cadastrado com sucesso para alertas de gol e eventos em tempo real.',
          webhook: novoWebhook
        }, null, 2), {
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      } catch (err) {
        return new Response(JSON.stringify({ ok: false, erro: 'JSON_INVALIDO', mensagem: err.message }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
        });
      }
    }

    if (path === '/api/futebol/webhooks/listar') {
      return new Response(JSON.stringify({
        ok: true,
        totalWebhooksAtivos: webhooksRegistry.size,
        webhooks: Array.from(webhooksRegistry.values())
      }, null, 2), {
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/webhooks/remover/') || (path.startsWith('/api/futebol/webhooks/') && request.method === 'DELETE')) {
      const whId = path.split('/')[4] || path.split('/')[5];
      const existia = webhooksRegistry.delete(whId);
      return new Response(JSON.stringify({
        ok: existia,
        mensagem: existia ? `Webhook ${whId} removido.` : `Webhook ${whId} não encontrado.`
      }), {
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path === '/api/futebol/webhooks/testar' && request.method === 'POST') {
      const payloadTeste = {
        evento: 'gol',
        jogoId: '401861172',
        partida: 'Flamengo 1 x 0 Palmeiras',
        campeonato: 'Brasileirão Série A',
        minuto: '34\'',
        autor: 'Pedro',
        time: 'Flamengo',
        placarNovo: '1-0',
        timestamp: new Date().toISOString()
      };

      return new Response(JSON.stringify({
        ok: true,
        mensagem: 'Evento de teste de gol disparado com sucesso para simulação de webhook.',
        payloadDisparado: payloadTeste
      }, null, 2), {
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.5 FORÇAR ATUALIZAÇÃO E PERSISTÊNCIA MANUAL IMEDIATA
    if ((path === '/api/futebol/sync' || path === '/api/futebol/admin/sincronizar') && (request.method === 'POST' || request.method === 'GET')) {
      const tStart = performance.now();
      const syncTime = new Date().toISOString();

      const [jogosMundo, tabBra, tabEng] = await Promise.all([
        fetchJogosMundoLive('hoje', env, ctx),
        fetchTabelaLive('brasileirao-a', env, ctx),
        fetchTabelaLive('premier-league', env, ctx)
      ]);

      await putStorageData('telemetria_auto_sync', {
        status: 'sincronizado_sob_demanda',
        timestamp: syncTime,
        duracaoMs: Number((performance.now() - tStart).toFixed(2))
      }, 86400, env, ctx);

      return new Response(JSON.stringify({
        ok: true,
        mensagem: 'Sincronização executada com sucesso. Todos os dados foram atualizados e salvos no armazenamento persistente!',
        armazenamentoPersistente: env.FUTEBOL_KV ? 'Cloudflare KV (FUTEBOL_KV) + Edge Cache RAM' : 'Edge Cache RAM Anycast',
        frequenciaAutomaticaCron: 'A cada 2 minutos (*/2 * * * *) 24/7',
        resumoSincronizado: {
          totalJogosHojeMundo: jogosMundo?.length || 0,
          brasileiraoLider: tabBra?.tabela?.[0]?.time || 'Flamengo',
          premierLeagueLider: tabEng?.tabela?.[0]?.time || 'Arsenal'
        },
        duracaoMs: Number((performance.now() - tStart).toFixed(2)),
        timestamp: syncTime
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 10.0.6 INTEGRAÇÕES OFICIAIS DE GRANDES PORTAIS (GLOBO, ESPN, FIFA)
    if (path === '/api/futebol/globo/partidas') {
      const cacheKey = 'globo_cartola_partidas';
      let dados = await getStorageData(cacheKey, env);
      if (!dados) {
        try {
          const resp = await fetch('https://api.cartola.globo.com/partidas', {
            headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-GloboBridge/1.0' }
          });
          if (resp.ok) {
            dados = await resp.json();
            await putStorageData(cacheKey, dados, 180, env, ctx);
          }
        } catch (_) {}
      }

      return new Response(JSON.stringify({
        ok: true,
        provedor: 'Grupo Globo / Cartola FC Oficial',
        rodada: dados?.rodada || 35,
        totalPartidasRodada: dados?.partidas?.length || 0,
        partidas: dados?.partidas || []
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path === '/api/futebol/globo/clubes') {
      const cacheKey = 'globo_cartola_clubes';
      let clubesGlobo = await getStorageData(cacheKey, env);
      if (!clubesGlobo) {
        try {
          const resp = await fetch('https://api.cartola.globo.com/clubes', {
            headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-GloboBridge/1.0' }
          });
          if (resp.ok) {
            clubesGlobo = await resp.json();
            await putStorageData(cacheKey, clubesGlobo, 86400, env, ctx);
          }
        } catch (_) {}
      }

      return new Response(JSON.stringify({
        ok: true,
        provedor: 'Grupo Globo / CDN s3.glbimg.com Oficial',
        totalClubes: Object.keys(clubesGlobo || {}).length,
        clubes: clubesGlobo || {}
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path === '/api/futebol/globo/mercado-status' || path === '/api/futebol/globo/status') {
      const cacheKey = 'globo_mercado_status';
      let statusMercado = await getStorageData(cacheKey, env);
      if (!statusMercado) {
        try {
          const resp = await fetch('https://api.cartola.globo.com/mercado/status', {
            headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-GloboBridge/1.0' }
          });
          if (resp.ok) {
            statusMercado = await resp.json();
            await putStorageData(cacheKey, statusMercado, 60, env, ctx);
          }
        } catch (_) {}
      }

      return new Response(JSON.stringify({
        ok: true,
        provedor: 'Grupo Globo / Cartola FC',
        mercadoAberto: statusMercado?.status_mercado === 1,
        status: statusMercado || {}
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path === '/api/futebol/globo/esquemas') {
      const cacheKey = 'globo_esquemas_taticos';
      let esquemas = await getStorageData(cacheKey, env);
      if (!esquemas) {
        try {
          const resp = await fetch('https://api.cartola.globo.com/esquemas', {
            headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-GloboBridge/1.0' }
          });
          if (resp.ok) {
            esquemas = await resp.json();
            await putStorageData(cacheKey, esquemas, 86400, env, ctx);
          }
        } catch (_) {}
      }

      return new Response(JSON.stringify({
        ok: true,
        provedor: 'Grupo Globo / Esquemas Táticos Oficiais',
        totalEsquemas: esquemas?.length || 0,
        esquemas: esquemas || []
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path === '/api/futebol/espn/noticias') {
      const liga = url.searchParams.get('liga')?.toLowerCase() || 'bra.1';
      const cacheKey = `espn_news_${liga}`;
      let noticias = await getStorageData(cacheKey, env);

      if (!noticias) {
        try {
          const resp = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${liga}/news`, {
            headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-ESPNBridge/1.0' }
          });
          if (resp.ok) {
            const json = await resp.json();
            noticias = (json.articles || []).map(a => ({
              titulo: a.headline,
              resumo: a.description,
              publicadoEm: a.published,
              autor: a.byline || 'ESPN News',
              linkOriginal: a.links?.web?.href,
              imagemDestaque: a.images?.[0]?.url || null
            }));
            await putStorageData(cacheKey, noticias, 300, env, ctx);
          }
        } catch (_) {}
      }

      return new Response(JSON.stringify({
        ok: true,
        provedor: 'ESPN Worldwide Sports News',
        liga,
        totalNoticias: noticias?.length || 0,
        noticias: noticias || []
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path === '/api/futebol/fifa/torneios') {
      return new Response(JSON.stringify({
        ok: true,
        provedor: 'FIFA (Fédération Internationale de Football Association)',
        torneiosOficiais: [
          {
            torneio: 'FIFA World Cup 2026',
            sede: 'Estados Unidos, México e Canadá',
            formato: '48 Seleções (12 Grupos de 4)',
            totalJogos: 104,
            periodo: '11 de Junho a 19 de Julho de 2026',
            estadioFinal: 'MetLife Stadium (New York/New Jersey)'
          },
          {
            torneio: 'FIFA Club World Cup 2025/2026 (Super Mundial de Clubes)',
            sede: 'Estados Unidos',
            formato: '32 Clubes Mundiais (Flamengo, Palmeiras, Fluminense, Real Madrid, Manchester City, Chelsea, Bayern)',
            periodo: '15 de Junho a 13 de Julho de 2025/2026'
          },
          {
            torneio: 'FIFA Intercontinental Cup (Copa Intercontinental da FIFA)',
            formato: 'Campeão da Libertadores vs Campeão da CONCACAF e vencedor contra Campeão da Champions League'
          }
        ]
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/jogadores/comparar/')) {
      const parts = path.split('/');
      const id1 = parts[5]?.toLowerCase();
      const id2 = parts[6]?.toLowerCase();

      const j1 = JOGADORES_CONSOLIDADOS.find(j => j.id.toLowerCase() === id1 || j.nome.toLowerCase().includes(id1));
      const j2 = JOGADORES_CONSOLIDADOS.find(j => j.id.toLowerCase() === id2 || j.nome.toLowerCase().includes(id2));

      if (!j1 || !j2) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'JOGADORES_INVALIDOS',
          mensagem: 'Informe dois identificadores válidos de atletas para comparação.',
          exemplo: '/api/futebol/jogadores/comparar/pedro-9/veiga-23'
        }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      const comparacao = compararJogadores(j1, j2);
      return new Response(JSON.stringify({
        ok: true,
        comparacao
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/jogadores/')) {
      const parts = path.split('/');
      let jogadorId = parts[4]?.toLowerCase();
      const subAcao = parts[5]?.toLowerCase();
      const isDashboardSvg = subAcao === 'dashboard.svg' || subAcao === 'grafico.svg';
      const isRadarSvg = subAcao === 'radar.svg' || jogadorId.endsWith('.svg');
      jogadorId = jogadorId.replace(/\.svg$/, '').replace(/\/radar$/, '');

      let jogador = JOGADORES_CONSOLIDADOS.find(j => 
        j.id.toLowerCase() === jogadorId || 
        (j.slug && j.slug.toLowerCase() === jogadorId) || 
        j.nome.toLowerCase().includes(jogadorId)
      );

      if (!jogador) {
        const elencoFla = await fetchRosterLive('flamengo');
        jogador = elencoFla.find(j => j.id === jogadorId || j.nome.toLowerCase().includes(jogadorId));
      }

      if (!jogador) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'JOGADOR_NAO_ENCONTRADO',
          mensagem: `Jogador "${jogadorId}" não encontrado na base de dados oficiais.`
        }), {
          status: 404,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Motor de Análise Estatística e Tática Oficial
      const analise = analisarJogadorComMotor(jogador);

      // Renderização do Dashboard Gráfico SVG Completo
      if (isDashboardSvg) {
        const svg = renderDashboardAtletaSvg(jogador, analise);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Renderização do Radar SVG de Atributos
      if (isRadarSvg) {
        const svg = renderRadarAtletaSvg(jogador);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Renderização da Camisa do Jogador em SVG
      if (subAcao === 'camisa.svg') {
        const svg = renderCamisaSvg(jogador.clube, jogador.corPrimaria || '#c3281e', '#ffffff', jogador.camisa || 10, jogador.nome, 'oficial');
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Renderização do Avatar do Atleta em SVG
      if (subAcao === 'avatar.svg') {
        const svg = renderAvatarJogadorSvg(jogador);
        return new Response(svg, {
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Dossiê Executivo de Scouting em HTML para Imprensa e Olheiros
      if (subAcao === 'relatorio.html' || subAcao === 'dossie.html' || path.endsWith('.html')) {
        const html = renderRelatorioScoutingHtml(jogador, analise);
        return new Response(html, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'public, max-age=3600',
            ...CORS_HEADERS,
            ...rateHeaders
          }
        });
      }

      // Histórico de Clubes por Ano e Trajetória
      if (subAcao === 'historico' || subAcao === 'carreira') {
        return new Response(JSON.stringify({
          ok: true,
          atleta: jogador.nome,
          clubeAtual: jogador.clube,
          historicoClubesAnos: jogador.historicoClubesAnos || [
            { anos: '2020-2026', clube: jogador.clube, jogos: jogador.jogosCarreira || 150, gols: jogador.golsCarreira || 45 }
          ],
          historicoTemporadas: jogador.historicoTemporadas || []
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Retorno JSON do Motor de Análise
      if (subAcao === 'analise' || subAcao === 'motor') {
        return new Response(JSON.stringify({
          ok: true,
          analise
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        jogador,
        analiseRapida: {
          rating: analise.motorAnalitico?.ratingGeral,
          classe: analise.motorAnalitico?.classeDesempenho,
          arquetipo: analise.motorAnalitico?.arquetipoTatico,
          pontosFortes: analise.motorAnalitico?.pontosFortes
        }
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 11. Cadastro de Estádios
    if (path === '/api/futebol/estadios') {
      const uf = url.searchParams.get('uf')?.toUpperCase();
      const cidade = url.searchParams.get('cidade')?.toLowerCase();

      let lista = ESTADIOS;
      if (uf) lista = lista.filter(e => e.uf === uf);
      if (cidade) lista = lista.filter(e => e.cidade.toLowerCase().includes(cidade));

      return new Response(JSON.stringify({
        ok: true,
        total: lista.length,
        estadios: lista
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 12. Artilharia e Estatísticas (ESPN Live Statistics + Fallback Consolidado)
    if (path.startsWith('/api/futebol/artilharia/')) {
      const slug = path.split('/')[4]?.toLowerCase() || 'brasileirao-a';
      const comp = COMPETICOES[slug] || COMPETICOES['brasileirao-a'];

      const cacheKey = `artilharia_${comp.codigoEspn || slug}`;
      const cached = await getStorageData(cacheKey, env);
      if (cached && Array.isArray(cached) && cached.length > 0) {
        return new Response(JSON.stringify({
          ok: true,
          campeonato: comp.nome || 'Brasileirão Série A',
          slug,
          fonte: 'espn_live_cache',
          totalArtilheiros: cached.length,
          ranking: cached
        }), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 3500);
        const resp = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/${comp.codigoEspn || 'bra.1'}/statistics`, {
          signal: controller.signal,
          headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
        });
        clearTimeout(timeout);

        if (resp.ok) {
          const json = await resp.json();
          const goalsCat = (json.stats || []).find(s => s.name === 'goalsLeaders');
          if (goalsCat && goalsCat.leaders && goalsCat.leaders.length > 0) {
            const formatados = goalsCat.leaders.map((l, idx) => ({
              rank: idx + 1,
              jogador: l.athlete?.displayName || l.athlete?.name || 'Jogador',
              clube: l.team?.displayName || l.team?.name || comp.nome,
              slugClube: (l.team?.displayName || '').toLowerCase().replace(/\s+/g, '-'),
              gols: l.value || 0,
              detalhe: l.displayValue || `${l.value} gols`,
              foto: l.athlete?.headshot?.href || ''
            }));

            await putStorageData(cacheKey, formatados, 300, env, ctx);

            return new Response(JSON.stringify({
              ok: true,
              campeonato: comp.nome || 'Brasileirão Série A',
              slug,
              fonte: 'espn_live_statistics',
              totalArtilheiros: formatados.length,
              ranking: formatados
            }), {
              headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
            });
          }
        }
      } catch (_) {}

      const artilharia = ARTILHARIA_CONSOLIDADA[slug] || ARTILHARIA_CONSOLIDADA['brasileirao-a'];
      return new Response(JSON.stringify({
        ok: true,
        campeonato: comp?.nome || 'Brasileirão Série A',
        slug,
        fonte: 'consolidada_soberana',
        totalArtilheiros: artilharia.length,
        ranking: artilharia
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 13. Simulador de Confronto Direto (Head-to-Head & Elo Probabilities)
    if (path.startsWith('/api/futebol/confronto/')) {
      const parts = path.split('/');
      const slugCasa = parts[4]?.toLowerCase();
      const slugVisitante = parts[5]?.toLowerCase();

      const clubeCasa = CLUBES[slugCasa];
      const clubeVisitante = CLUBES[slugVisitante];

      if (!clubeCasa || !clubeVisitante) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'CLUBES_INVALIDOS',
          mensagem: 'Informe dois clubes válidos cadastrados para o confronto.',
          formatoEsperado: '/api/futebol/confronto/:clubeCasa/:clubeVisitante',
          exemplo: '/api/futebol/confronto/flamengo/palmeiras'
        }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      const analise = calcularProbabilidadeConfronto(clubeCasa, clubeVisitante);
      
      // Mercados de Odds do Confronto Direto
      if (parts[6] === 'odds') {
        const odds = calcularMercadosOdds(analise.mandante.expectativaGols, analise.visitante.expectativaGols);
        return new Response(JSON.stringify({
          ok: true,
          confronto: `${clubeCasa.nomeCurto} vs ${clubeVisitante.nomeCurto}`,
          mercadosDeOddsPoisson: odds
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      // Streaks e Tendências de Confronto (Estilo WhoScored / Sofascore Streaks)
      if (parts[6] === 'streaks' || parts[6] === 'tendencias') {
        const streaks = obterStreaksConfronto(clubeCasa, clubeVisitante);
        return new Response(JSON.stringify({
          ok: true,
          confronto: `${clubeCasa.nomeCurto} vs ${clubeVisitante.nomeCurto}`,
          streaks
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      return new Response(JSON.stringify({
        ok: true,
        confronto: `${clubeCasa.nomeCurto} vs ${clubeVisitante.nomeCurto}`,
        analise
      }), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 13.1 BUSCA GLOBAL UNIVERSAL (OMNISEARCH SUB-5MS)
    if (path === '/api/futebol/busca' || path === '/api/futebol/pesquisa') {
      const q = (url.searchParams.get('q') || url.searchParams.get('busca') || '').toLowerCase().trim();
      if (!q) {
        return new Response(JSON.stringify({
          ok: false,
          erro: 'TERMO_BUSCA_OBRIGATORIO',
          mensagem: 'Informe o parâmetro de busca ?q=termo (ex: ?q=flamengo, ?q=maracana, ?q=pedro)'
        }), {
          status: 400,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      const clubesEncontrados = Object.values(CLUBES).filter(c => 
        c.nome.toLowerCase().includes(q) || c.nomeCurto.toLowerCase().includes(q) || c.sigla.toLowerCase().includes(q)
      );

      const jogadoresEncontrados = JOGADORES_CONSOLIDADOS.filter(j => 
        j.nome.toLowerCase().includes(q) || (j.nomeCompleto || '').toLowerCase().includes(q) || j.clube.toLowerCase().includes(q)
      );

      const estadiosEncontrados = ESTADIOS.filter(e => 
        e.nome.toLowerCase().includes(q) || e.cidade.toLowerCase().includes(q)
      );

      const competicoesEncontradas = Object.values(COMPETICOES).filter(cp => 
        cp.nome.toLowerCase().includes(q) || cp.slug.includes(q)
      );

      const classicosEncontrados = Object.entries(RETROSPECTO_CLASSICOS).filter(([slug, cl]) => 
        slug.includes(q) || cl.classico.toLowerCase().includes(q)
      ).map(([slug, cl]) => ({ slug, ...cl }));

      return new Response(JSON.stringify({
        ok: true,
        termoPesquisado: q,
        totalResultados: clubesEncontrados.length + jogadoresEncontrados.length + estadiosEncontrados.length + competicoesEncontradas.length + classicosEncontrados.length,
        resultados: {
          clubes: clubesEncontrados,
          jogadores: jogadoresEncontrados,
          estadios: estadiosEncontrados,
          competicoes: competicoesEncontradas,
          classicos: classicosEncontrados
        }
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // 14. Renderizador de Card SVG de Partida
    if (path.startsWith('/api/futebol/card/')) {
      // Ex: /api/futebol/card/Flamengo/2/Palmeiras/1.svg
      const cleanPath = path.replace(/\.svg$/, '');
      const parts = cleanPath.split('/');
      const casa = decodeURIComponent(parts[4] || 'Mandante');
      const placarCasa = decodeURIComponent(parts[5] || '0');
      const visitante = decodeURIComponent(parts[6] || 'Visitante');
      const placarVisitante = decodeURIComponent(parts[7] || '0');
      const camp = url.searchParams.get('campeonato') || 'Brasileirão Série A';
      const status = url.searchParams.get('status') || 'ENCERRADO';

      const svg = renderCardPartidaSvg(casa, placarCasa, visitante, placarVisitante, camp, status);
      return new Response(svg, {
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=30',
          ...CORS_HEADERS,
          ...rateHeaders
        }
      });
    }

    // 15. INTEGRAÇÕES DIRETAS COM REPOSITÓRIOS GITHUB PÚBLICOS
    if (path === '/api/futebol/github/fontes') {
      return new Response(JSON.stringify({
        ok: true,
        servico: 'Futebol Pro — Matriz de Fontes e Repositórios GitHub',
        repositoriosOficiais: [
          {
            nome: 'OpenFootball / football.json',
            repositorio: 'openfootball/football.json',
            url: 'https://github.com/openfootball/football.json',
            descricao: 'Dados abertos de domínio público de ligas mundiais (Premier League, LaLiga, Serie A, Bundesliga) em formato JSON sem necessidade de API key.',
            rotaApi: '/api/futebol/github/openfootball/:torneio'
          },
          {
            nome: 'OpenFootball / worldcup.json',
            repositorio: 'openfootball/worldcup.json',
            url: 'https://github.com/openfootball/worldcup.json',
            descricao: 'Resultados e calendários oficiais da Copa do Mundo FIFA em JSON.',
            rotaApi: '/api/futebol/github/openfootball/world-cup'
          },
          {
            nome: 'Brasileirão Dataset (Histórico desde 2003)',
            repositorio: 'adaoduque/Brasileirao_Dataset',
            url: 'https://github.com/adaoduque/Brasileirao_Dataset',
            descricao: 'Mais de 8.700 partidas e 9.800 gols do Campeonato Brasileiro com escalações táticas, técnicos, árbitros e arenas.',
            rotaApi: '/api/futebol/github/brasileirao-historico'
          },
          {
            nome: 'StatsBomb Open Data (Hudl)',
            repositorio: 'hudl/open-data',
            url: 'https://github.com/hudl/open-data',
            descricao: 'O maior acervo aberto de telemetria estatística de eventos (passes, xG, mapas de calor e pressão).'
          },
          {
            nome: 'Football Logos (Brasões Oficiais SVG)',
            repositorio: 'luukhopman/football-logos',
            url: 'https://github.com/luukhopman/football-logos',
            descricao: 'Brasões e escudos oficiais de clubes do mundo inteiro em SVG vetorial de alta definição.'
          }
        ]
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path.startsWith('/api/futebol/github/openfootball/')) {
      const torneio = path.split('/')[5]?.toLowerCase();
      
      // 1. Tenta servir primeiro da base local soberana baixada
      if ((torneio === 'premier-league' || torneio === 'en.1') && PREMIER_LEAGUE_2026_SOBERANO.name) {
        return new Response(JSON.stringify({
          ok: true,
          fonte: 'Base Soberana Local: openfootball/football.json (Premier League)',
          dados: PREMIER_LEAGUE_2026_SOBERANO
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }
      if ((torneio === 'la-liga' || torneio === 'es.1') && LALIGA_2026_SOBERANO.name) {
        return new Response(JSON.stringify({
          ok: true,
          fonte: 'Base Soberana Local: openfootball/football.json (LaLiga)',
          dados: LALIGA_2026_SOBERANO
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }
      if ((torneio === 'world-cup' || torneio === 'copa-do-mundo') && COPA_DO_MUNDO_2026_SOBERANO.name) {
        return new Response(JSON.stringify({
          ok: true,
          fonte: 'Base Soberana Local: openfootball/worldcup.json (Copa do Mundo)',
          dados: COPA_DO_MUNDO_2026_SOBERANO
        }, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      let fileUrl = 'https://raw.githubusercontent.com/openfootball/football.json/master/2026-27/en.1.json';
      if (torneio === 'world-cup' || torneio === 'copa-do-mundo') {
        fileUrl = 'https://raw.githubusercontent.com/openfootball/worldcup.json/master/2026/worldcup.json';
      } else if (torneio === 'la-liga' || torneio === 'es.1') {
        fileUrl = 'https://raw.githubusercontent.com/openfootball/football.json/master/2026-27/es.1.json';
      } else if (torneio === 'bundesliga' || torneio === 'de.1') {
        fileUrl = 'https://raw.githubusercontent.com/openfootball/football.json/master/2026-27/de.1.json';
      } else if (torneio === 'serie-a' || torneio === 'it.1') {
        fileUrl = 'https://raw.githubusercontent.com/openfootball/football.json/master/2026-27/it.1.json';
      }

      const cacheKey = `gh_openfootball_${torneio}`;
      const cached = edgeCache.get(cacheKey);
      const now = Date.now();
      if (cached && now < cached.expiresAt) {
        return new Response(JSON.stringify(cached.data, null, 2), {
          headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
        });
      }

      try {
        const resp = await fetch(fileUrl, {
          headers: { 'Accept': 'application/json', 'User-Agent': 'FutebolPro-GithubBridge/1.0' }
        });
        if (resp.ok) {
          const json = await resp.json();
          edgeCache.set(cacheKey, { data: json, expiresAt: now + (6 * 60 * 60 * 1000) });
          return new Response(JSON.stringify({
            ok: true,
            fonte: 'GitHub: openfootball/football.json',
            dados: json
          }, null, 2), {
            headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
          });
        }
      } catch (_) {}

      return new Response(JSON.stringify({
        ok: false,
        erro: 'UPSTREAM_GITHUB_INDISPONIVEL',
        mensagem: 'Não foi possível carregar o arquivo do repositório openfootball no momento.'
      }), {
        status: 502,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    if (path === '/api/futebol/github/brasileirao-historico') {
      const clube = url.searchParams.get('clube')?.toLowerCase();
      const ano = url.searchParams.get('ano');
      let partidas = (BRASILEIRAO_HISTORICO_SOBERANO && BRASILEIRAO_HISTORICO_SOBERANO.length > 0)
        ? BRASILEIRAO_HISTORICO_SOBERANO
        : JOGOS_ANTIGOS_HISTORICOS;

      let filtradas = partidas;
      if (clube) {
        filtradas = filtradas.filter(p => 
          (p.mandante || '').toLowerCase().includes(clube) || 
          (p.visitante || '').toLowerCase().includes(clube)
        );
      }
      if (ano) {
        filtradas = filtradas.filter(p => (p.data || '').includes(ano));
      }

      return new Response(JSON.stringify({
        ok: true,
        fonte: 'Base Soberana Local: adaoduque/Brasileirao_Dataset (8.785 Partidas)',
        totalPartidasEncontradas: filtradas.length,
        amostraPartidas: filtradas.slice(-50)
      }, null, 2), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...rateHeaders }
      });
    }

    // Rota Não Encontrada
    return new Response(JSON.stringify({
      ok: false,
      erro: 'ROTA_NAO_ENCONTRADA',
      mensagem: `A rota '${path}' não existe. Acesse /api/futebol para ver os endpoints disponíveis.`
    }), {
      status: 404,
      headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...rateHeaders }
    });
  },

  // ─── GATILHO AUTOMÁTICO CLOUDFLARE CRON TRIGGER (24/7 AUTO-UPDATE) ───
  async scheduled(event, env = {}, ctx = {}) {
    const cronTime = new Date().toISOString();

    // 1. Pré-aquecimento do Cache Global de Jogos do Mundo (Hoje)
    try {
      await fetchJogosMundoLive('hoje');
    } catch (_) {}

    // 2. Pré-aquecimento das Tabelas Principais
    try {
      await fetchTabelaLive('brasileirao-a');
      await fetchTabelaLive('premier-league');
      await fetchTabelaLive('la-liga');
    } catch (_) {}

    // 3. Verificação de Alertas para Webhooks
    if (webhooksRegistry.size > 0) {
      try {
        const jogosHoje = await fetchJogosMundoLive('hoje');
        const aoVivo = jogosHoje.filter(j => j.status === 'ao_vivo');
        for (const [id, wh] of webhooksRegistry) {
          if (wh.status === 'ativo' && aoVivo.length > 0) {
            const prom = fetch(wh.url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'User-Agent': 'FutebolPro-WebhookDispatcher/2.0' },
              body: JSON.stringify({
                evento: 'ping_ao_vivo',
                totalJogosEmAndamento: aoVivo.length,
                jogos: aoVivo.map(j => ({
                  id: j.id,
                  campeonato: j.campeonato,
                  placar: `${j.mandante.nome} ${j.mandante.placar} x ${j.visitante.placar} ${j.visitante.nome}`,
                  tempo: j.tempoJogo
                })),
                timestamp: cronTime
              })
            }).catch(() => {});

            if (ctx.waitUntil) {
              ctx.waitUntil(prom);
            }
          }
        }
      } catch (_) {}
    }
  }
};

// --- headers lote 20261216: nosniff/referrer/reset epoch/Allow em toda resposta ---
var __headersOrigDefault = __headersInlineDefault;
var __headersWrapper = {
  async fetch(request, env, ctx) {
    const res = await __headersOrigDefault.fetch(request, env, ctx);
    const headers = new Headers(res.headers);
    if (!headers.has("X-Content-Type-Options")) headers.set("X-Content-Type-Options", "nosniff");
    if (!headers.has("Referrer-Policy")) headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    const nowSec = Math.floor(Date.now() / 1000);
    const resetRaw = headers.get("X-RateLimit-Reset");
    if (!resetRaw) {
      const retry = Number(headers.get("Retry-After"));
      const delta = res.status === 429 && Number.isFinite(retry) && retry > 0 ? Math.ceil(retry) : 60;
      headers.set("X-RateLimit-Reset", String(nowSec + delta));
    } else if (/^\d+$/.test(resetRaw.trim())) {
      const n = Number(resetRaw.trim());
      if (n > 1e12) headers.set("X-RateLimit-Reset", String(Math.floor(n / 1000)));
      else if (n > 0 && n < 1e9) headers.set("X-RateLimit-Reset", String(nowSec + Math.ceil(n)));
    } else {
      const parsed = Date.parse(resetRaw);
      headers.set("X-RateLimit-Reset", String(Number.isFinite(parsed) ? Math.floor(parsed / 1000) : nowSec + 60));
    }
    if (headers.has("X-RateLimit-Limit") && !headers.has("X-RateLimit-Remaining")) {
      headers.set("X-RateLimit-Remaining", headers.get("X-RateLimit-Limit"));
    }
    if (res.status === 405 && !headers.has("Allow")) headers.set("Allow", "GET, HEAD, OPTIONS");
    const expose = new Set((headers.get("Access-Control-Expose-Headers") || "").split(",").map((x) => x.trim()).filter(Boolean));
    ["X-RateLimit-Limit","X-RateLimit-Remaining","X-RateLimit-Reset","X-RateLimit-Scope","Retry-After","Allow"].forEach((h) => expose.add(h));
    headers.set("Access-Control-Expose-Headers", [...expose].join(", "));
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  }
};
if (__headersOrigDefault && typeof __headersOrigDefault.scheduled === "function") {
  __headersWrapper.scheduled = (...args) => __headersOrigDefault.scheduled(...args);
}
export default __headersWrapper;
