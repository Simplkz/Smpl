// TAP-189: the assistant of one purchase. It answers eight questions out of the count of the server (rfq/decide.ts) and of nothing else: no
// model, no network, no action. Words of suppliers are never read as orders, only shown as their words. Every sentence says what it is:
// 'fact' - it stands in an offer or in the request, 'count' - arithmetic, 'guess' - an assumption, 'advice' - what a person may do.
// Pure functions: a sentence is { kind, key, vars }; the page puts the words of the language in. vars: money in minor units under "sum…",
// suppliers under "who", codes under "codes", a line under "line".

export const QUESTIONS = ['best', 'unfit', 'clarify', 'analog', 'more', 'agree', 'risks', 'why'];
/** Words that ask one of the questions; "+" needs both. The same way of matching as in dock.js. */
export const ASKS = {
  best: 'выгодн дешев лучш тиімді арзан жақсы best cheap',
  unfit: 'не+соответств не+подход почему+исключ исключ сәйкес+емес неге+шығар unfit not+fit excluded why+out',
  clarify: 'уточнить уточн характеристик нақтыла сипаттама clarify characteristic',
  analog: 'аналог замен эквивалент балама ауыстыр equivalent analog replace',
  more: 'количеств больше+взять увелич сан көбейт quantity increase more+buy',
  agree: 'согласовать услови спросить+поставщ договор келісу шарт agree terms negotiate',
  risks: 'риск опасн қауіп тәуекел risk danger',
  why: 'почему+рекоменд почему+вариант обоснов неге+ұсын негізде why+recommend reason',
};
export function match(text) {
  const words = String(text ?? '').toLowerCase().match(/[\p{L}\d]{2,}/gu) ?? [], has = (stem) => words.some((w) => w.startsWith(stem));
  const scored = Object.entries(ASKS).map(([q, list]) => [q, list.split(' ').reduce((n, x) => { const parts = x.split('+'); return parts.every(has) ? n + (parts.length > 1 ? 4 : 3) : n; }, 0)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  return scored[0]?.[0] ?? null;
}

const fact = (key, vars = {}) => ({ kind: 'fact', key, vars }), count = (key, vars = {}) => ({ kind: 'count', key, vars }), guess = (key, vars = {}) => ({ kind: 'guess', key, vars }), advice = (key, vars = {}) => ({ kind: 'advice', key, vars });
const less = (a, b) => (BigInt(a) - BigInt(b)).toString();

/** x: the answer of /decision/options; kind: the way that is looked at; bigger: the same count with a larger quantity, for the question about it. */
export function answer(question, x, { kind = 'cheapest', bigger = null } = {}) {
  const option = x.options[kind] ?? x.options.cheapest, nothing = [x.answers ? fact('cpNone') : fact('cpNoOffers'), ...(x.relax?.length ? [count('cpNoneRelax', { rules: x.relax })] : []), advice(x.answers ? 'cpNoneDo' : 'cpNoOffersDo')];
  const shares = option?.suppliers ?? [], line = (no) => { const l = (x.lines ?? []).find((y) => y.lineNo === no); return l ? `${no}. ${l.name}` : String(no); };
  switch (question) {
    case 'best': {
      if (!x.options.cheapest) return nothing;
      const best = x.options.cheapest, next = Object.values(x.options).filter((o) => o && BigInt(o.totalMinor) > BigInt(best.totalMinor)).sort((a, b) => (BigInt(a.totalMinor) < BigInt(b.totalMinor) ? -1 : 1))[0];
      return [count('cpBestIs', { who: best.suppliers.map((s) => s.supplierNo), sum: best.totalMinor, days: best.leadDays }), next ? count('cpBestNext', { who: next.suppliers.map((s) => s.supplierNo), sum: less(next.totalMinor, best.totalMinor) }) : fact('cpBestOnly'),
        ...(best.open?.length ? [guess('cpNotFinal', { open: best.open })] : []), ...(x.vatMixed ? [fact('cpVatMixed')] : []), advice('cpBestDo')];
    }
    case 'unfit': {
      const wrong = (x.fits ?? []).filter((f) => f.state === 'no').flatMap((f) => f.points.filter((p) => p.weight === 'must' && p.state === 'differs').map((p) => fact(p.given ? 'cpUnfitPoint' : 'cpUnfitWord', { who: [f.supplierNo], line: line(f.lineNo), asked: p.name, given: p.given ?? '' })));
      const others = [...x.excluded.map((e) => fact('cpOutWhole', { who: [e.supplierNo], reason: e.reason })), ...(x.left ?? []).filter((e) => e.reason !== 'unfit').map((e) => fact('cpOutLine', { who: [e.supplierNo], line: line(e.lineNo), left: e.reason }))];
      return wrong.length || others.length ? [...wrong.slice(0, 8), ...others.slice(0, 8), advice('cpUnfitDo')] : [fact('cpUnfitNone')];
    }
    case 'clarify': {
      const open = (x.fits ?? []).flatMap((f) => f.points.filter((p) => p.weight !== 'wish' && (p.state === 'check' || p.state === 'unknown')).map((p) => fact(p.state === 'check' ? 'cpAskCheck' : 'cpAskUnknown', { who: [f.supplierNo], line: line(f.lineNo), asked: p.name, given: p.given ?? '' })));
      const word = (x.fits ?? []).some((f) => f.kind === 'exact' && f.points.length);
      return [...(open.length ? open.slice(0, 10) : [fact(x.fits?.length ? 'cpAskNone' : 'cpNoOffers')]), ...(word ? [guess('cpAskWord')] : []), ...(open.length || word ? [advice('cpAskDo')] : [])];
    }
    case 'analog': {
      const found = (x.fits ?? []).filter((f) => f.kind !== 'exact' && (x.analogs ?? []).some((a) => a.lineNo === f.lineNo && a.supplierNo === f.supplierNo) || f.kind === 'unfit');
      if (!found.length) return [fact(x.fits?.length ? 'cpAnalogNone' : 'cpNoOffers')];
      return [...found.slice(0, 8).map((f) => (f.kind === 'equivalent' ? fact : f.kind === 'unfit' ? fact : guess)({ equivalent: 'cpAnalogYes', potential: 'cpAnalogPotential', unfit: 'cpAnalogNo' }[f.kind], { who: [f.supplierNo], line: line(f.lineNo) })), advice('cpAnalogDo')];
    }
    case 'more': {
      if (!option) return nothing;
      if (!bigger) return [advice('cpMoreTry')];
      const now = bigger.options.cheapest, gone = (bigger.left ?? []).filter((e) => e.reason === 'short');
      return [guess('cpMoreGuess'), ...(now ? [count('cpMoreSum', { who: now.suppliers.map((s) => s.supplierNo), sum: now.totalMinor, sum2: x.options.cheapest.totalMinor })] : [count('cpMoreNone')]), ...gone.slice(0, 6).map((e) => fact('cpMoreShort', { who: [e.supplierNo], line: line(e.lineNo), n: e.qty })), advice('cpMoreDo')];
    }
    case 'agree': {
      if (!option) return nothing;
      const list = shares.filter((s) => s.known?.length || s.unknown?.length).map((s) => fact('cpAgree', { who: [s.supplierNo], codes: [...(s.known ?? []), ...(s.unknown ?? [])] }));
      return list.length ? [...list, advice('cpAgreeDo')] : [fact('cpAgreeNone'), advice('cpAgreeDo')];
    }
    case 'risks': {
      if (!x.risks?.length) return nothing;
      const rows = (option ? x.risks.filter((r) => shares.some((s) => s.supplierNo === r.supplierNo)) : x.risks).slice(0, 8);
      return [...rows.flatMap((r) => [r.known.length ? fact('cpRiskKnown', { who: [r.supplierNo], codes: r.known }) : fact('cpRiskNone', { who: [r.supplierNo] }), ...(r.unknown.length ? [guess('cpRiskUnknown', { who: [r.supplierNo], codes: r.unknown })] : [])]), advice('cpRiskDo')];
    }
    default: {
      if (!option) return nothing;
      return [count('cpWhyKind', { way: option.kind }), count('cpWhyCount', { n: x.considered, out: x.excluded.length + (x.left?.length ?? 0) }), count('cpWhySum', { sum: option.totalMinor, days: option.leadDays }), ...(option.open?.length ? [guess('cpNotFinal', { open: option.open })] : []), advice('cpWhyDo')];
    }
  }
}
