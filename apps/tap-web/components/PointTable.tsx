import type { Lang, Text } from '@/lib/data.ts';
import type { Point } from '@/lib/research.ts';
import { translator } from '@/lib/i18n.ts';

const look: Record<Point, string> = { meets: 'badge badge-ok', differs: 'badge badge-warn', check: 'badge badge-warn', unknown: 'badge' };
/** Characteristics in rows, equivalents in columns. No answer to a mandatory point is "not confirmed", never a match. */
export function PointTable({ lang, models, rows }: { lang: Lang; models: Text[]; rows: Array<{ name: Text; asked: Text; must: boolean; answers: Array<{ state: Point; value?: Text }> }> }) {
  const t = translator(lang);
  return (
    <div className="table-wrap" role="region" aria-label={t('eqTitle')} tabIndex={0}>
      <table className="side-by-side">
        <thead><tr><th scope="col">{t('eqAsked')}</th>{models.map((model) => <th key={model.en} scope="col">{model[lang]}</th>)}</tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name.en}>
              <th scope="row">{row.name[lang]}<span className="hint">{row.asked[lang]} · {t(row.must ? 'eqMust' : 'eqWish')}</span></th>
              {row.answers.map((answer, i) => (
                <td key={models[i]?.en}><span className={look[answer.state] + (answer.state === 'unknown' && row.must ? ' badge-warn' : '')}>{t(answer.state === 'unknown' && row.must ? 'eq_unconfirmed' : `eq_${answer.state}`)}</span>
                  {answer.value && <span className="point-value">{answer.value[lang]}</span>}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
