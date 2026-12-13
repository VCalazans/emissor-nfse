/**
 * Rotina contábil: o que dá para calcular só com as notas emitidas (lidas da Receita).
 * Tudo aqui é ESTIMATIVA para conferir com a contabilidade; o valor oficial do DAS sai do PGDAS-D.
 */
import type { Empresa, Historico } from './store.ts';

/** Anexo III do Simples Nacional (LC 123/2006, redação da LC 155/2016): [teto da faixa, alíquota, parcela a deduzir]. */
const ANEXO_III: readonly (readonly [number, number, number])[] = [
  [180_000, 0.06, 0],
  [360_000, 0.112, 9_360],
  [720_000, 0.135, 17_640],
  [1_800_000, 0.16, 35_640],
  [3_600_000, 0.21, 125_640],
  [4_800_000, 0.33, 648_000],
];

export function aliquotaEfetiva(rbt12: number): number {
  if (!(rbt12 > 0)) return ANEXO_III[0]![1];
  const faixa = ANEXO_III.find(([teto]) => rbt12 <= teto) ?? ANEXO_III[ANEXO_III.length - 1]!;
  return (rbt12 * faixa[1] - faixa[2]) / rbt12;
}

const mesesAtras = (mes: string, n: number): string => {
  const [a, m] = mes.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(a, m - 1 - n, 1)).toISOString().slice(0, 7);
};
const centavos = (v: number): number => Math.round(v * 100) / 100;
const diasAte = (hoje: string, data: string): number => Math.round((Date.parse(data) - Date.parse(hoje)) / 86_400_000);

export function rotina(h: Historico, empresa: Empresa | null, hoje: string, certificadoValidoAte?: string) {
  const mes = hoje.slice(0, 7);
  const porMes = new Map<string, { total: number; notas: number }>();
  for (const n of h.notas) {
    if (n.cancelada) continue;
    const m = n.competencia.slice(0, 7);
    const atual = porMes.get(m) ?? { total: 0, notas: 0 };
    porMes.set(m, { total: atual.total + n.valor, notas: atual.notas + 1 });
  }
  const doMes = (m: string) => porMes.get(m) ?? { total: 0, notas: 0 };

  // RBT12: receita dos 12 meses ANTERIORES ao mês de apuração.
  const janela = Array.from({ length: 12 }, (_, i) => mesesAtras(mes, i + 1));
  const rbt12Notas = centavos(janela.reduce((s, m) => s + doMes(m).total, 0));
  const primeiroMes = [...porMes.keys()].sort()[0];
  const cobreDozeMeses = Boolean(primeiroMes) && primeiroMes! <= janela[11]!;
  const manual = empresa?.rbt12Manual ?? null;
  const rbt12 = manual !== null && manual > 0 ? manual : rbt12Notas;
  const efetiva = aliquotaEfetiva(rbt12);

  const atual = doMes(mes);
  const anterior = doMes(mesesAtras(mes, 1));
  const [ano, m] = mes.split('-').map(Number) as [number, number];
  // Dia 20; se cair em sábado ou domingo, passa para a segunda. Feriados não são considerados.
  const dia20 = (a: number, mm: number): string => {
    const d = new Date(Date.UTC(a, mm - 1, 20));
    const semana = d.getUTCDay();
    if (semana === 6) d.setUTCDate(22);
    if (semana === 0) d.setUTCDate(21);
    return d.toISOString().slice(0, 10);
  };
  const vencDesteMes = dia20(ano, m); // DAS da competência anterior
  const proximoVenc = hoje <= vencDesteMes ? vencDesteMes : dia20(ano, m + 1);
  const competenciaDoProximo = hoje <= vencDesteMes ? mesesAtras(mes, 1) : mes;

  const prazos: { data: string; dias: number; titulo: string; detalhe: string; valorEstimado?: number }[] = [
    {
      data: proximoVenc,
      dias: diasAte(hoje, proximoVenc),
      titulo: `DAS de ${competenciaDoProximo.slice(5)}/${competenciaDoProximo.slice(0, 4)}`,
      detalhe: 'Vencimento do Simples Nacional (feriados não considerados)',
      valorEstimado: centavos((competenciaDoProximo === mes ? atual.total : anterior.total) * efetiva),
    },
  ];
  if (certificadoValidoAte) {
    const data = certificadoValidoAte.slice(0, 10);
    prazos.push({ data, dias: diasAte(hoje, data), titulo: 'Vencimento do certificado A1', detalhe: 'Renove antes para não parar de emitir' });
  }
  prazos.sort((a, b) => (a.data < b.data ? -1 : 1));

  const meta = empresa?.metaMensal ?? null;
  return {
    mei: empresa?.regime.opSimpNac === '2',
    mes,
    faturadoMes: centavos(atual.total),
    notasMes: atual.notas,
    rbt12,
    rbt12Notas,
    rbt12Origem: manual !== null && manual > 0 ? 'informado' : 'notas',
    cobreDozeMeses,
    primeiroMesLido: primeiroMes ?? null,
    aliquotaEfetiva: efetiva,
    dasEstimado: centavos(atual.total * efetiva),
    vencimentoDasDoMes: dia20(ano, m + 1),
    proLaboreMinimo: centavos(atual.total * 0.28),
    media12: centavos(rbt12 / 12),
    ultimosMeses: Array.from({ length: 6 }, (_, i) => mesesAtras(mes, 5 - i)).map((mm) => ({ mes: mm, total: centavos(doMes(mm).total), notas: doMes(mm).notas })),
    meta,
    naMeta: meta && meta > 0 ? { rbt12: meta * 12, aliquotaEfetiva: aliquotaEfetiva(meta * 12), dasMensal: centavos(meta * aliquotaEfetiva(meta * 12)), proLaboreMinimo: centavos(meta * 0.28) } : null,
    prazos,
  };
}
