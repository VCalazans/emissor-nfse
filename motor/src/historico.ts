/**
 * Histórico: lê da Receita (ADN, distribuição por NSU) as NFS-e que a empresa já emitiu,
 * por qualquer canal (portal web, app, outro sistema), e aprende com elas:
 * clientes recorrentes, serviço e valor habituais, endereço do tomador e o regime usado nas notas.
 *
 * É só leitura. Funciona com o certificado mesmo com a emissão em Produção bloqueada.
 */
import { writeFileSync } from 'node:fs';
import { parseNfseXml } from 'open-nfse';
import { clienteLeituraProducao, ErroApp, mensagemErro, reconectarLeitura } from './nfse.ts';
import { emSerie, store } from './store.ts';
import type { Endereco, Historico, Modelo, NotaHistorico } from './store.ts';

const so = (s: unknown): string => String(s ?? '').replace(/\D/g, '');
const dia = (d: unknown): string => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '');

const EVENTOS_DE_CANCELAMENTO = new Set(['CANCELAMENTO', 'CANCELAMENTO_POR_SUBSTITUICAO', 'CANCELAMENTO_DEFERIDO_ANALISE_FISCAL', 'CANCELAMENTO_POR_OFICIO']);

export interface DocumentoDistribuido {
  nsu: number;
  chaveAcesso: string;
  tipoDocumento: string;
  tipoEvento: string | null;
  xmlDocumento: string;
}

/** Converte o XML de uma NFS-e no registro enxuto do histórico. Devolve null se o emitente não for a empresa. */
export function lerNotaEmitida(xml: string, cnpjEmpresa: string, nsu: number, chaveDoc?: string): NotaHistorico | null {
  const nfse = parseNfseXml(xml) as any;
  const inf = nfse.infNFSe;
  const dps = inf.DPS.infDPS;
  const emitente = so(inf.emit?.identificador?.CNPJ ?? inf.emit?.identificador?.CPF ?? dps.prest?.identificador?.CNPJ);
  if (emitente !== so(cnpjEmpresa)) return null;

  const t = dps.toma;
  const idTomador = t?.identificador ?? {};
  const documento = so(idTomador.CNPJ ?? idTomador.CPF);
  const nac = t?.end?.localidade?.endNac;
  const endereco: Endereco | null =
    t?.end && nac
      ? { codMunicipio: String(nac.cMun), cep: so(nac.CEP), logradouro: t.end.xLgr, numero: String(t.end.nro), bairro: t.end.xBairro, ...(t.end.xCpl ? { complemento: t.end.xCpl } : {}) }
      : null;
  const tot = dps.valores?.trib?.totTrib ?? {};
  // A competência é lida do texto do XML: assim não depende de fuso.
  const competencia = /<dCompet>(\d{4}-\d{2}-\d{2})<\/dCompet>/.exec(xml)?.[1] ?? dia(dps.dCompet);

  return {
    chave: chaveDoc || inf.chaveAcesso,
    numero: String(inf.nNFSe ?? ''),
    emitidaEm: inf.dhProc instanceof Date ? inf.dhProc.toISOString() : '',
    competencia,
    tomador: t && documento ? { tipo: idTomador.CPF ? 'CPF' : 'CNPJ', documento, nome: String(t.xNome ?? ''), ...(t.email ? { email: t.email } : {}), endereco } : null,
    servico: { cTribNac: String(dps.serv.cServ.cTribNac), ...(dps.serv.cServ.cNBS ? { cNBS: String(dps.serv.cServ.cNBS) } : {}), descricao: String(dps.serv.cServ.xDescServ ?? '') },
    valor: Number(dps.valores.vServPrest.vServ),
    serie: String(dps.serie),
    nDPS: String(dps.nDPS),
    regime: {
      opSimpNac: String(dps.prest.regTrib.opSimpNac),
      ...(dps.prest.regTrib.regApTribSN ? { regApTribSN: String(dps.prest.regTrib.regApTribSN) } : {}),
      regEspTrib: String(dps.prest.regTrib.regEspTrib),
    },
    ...(typeof tot.pTotTribSN === 'number' ? { pTotTribSN: tot.pTotTribSN } : {}),
    cancelada: false,
    nsu,
  };
}

/** Aplica um lote de documentos ao histórico. Função pura sobre `h`, para poder ser testada sem rede. */
export function aplicarDocumentos(h: Historico, documentos: readonly DocumentoDistribuido[], cnpjEmpresa: string) {
  const resumo = { novas: 0, canceladas: 0, recebidas: 0, ilegiveis: 0 };
  const porChave = new Map(h.notas.map((n) => [n.chave, n]));
  const canceladas = new Set(h.chavesCanceladas);
  for (const doc of documentos) {
    if (doc.tipoDocumento === 'NFSE') {
      try {
        const nota = lerNotaEmitida(doc.xmlDocumento, cnpjEmpresa, doc.nsu, doc.chaveAcesso);
        if (!nota) {
          resumo.recebidas++;
          continue;
        }
        if (!porChave.has(nota.chave)) resumo.novas++;
        nota.cancelada = canceladas.has(nota.chave);
        porChave.set(nota.chave, nota);
        writeFileSync(store.caminhoArquivoNota(`${nota.chave}.xml`), doc.xmlDocumento, 'utf8');
      } catch {
        resumo.ilegiveis++;
      }
    } else if (doc.tipoDocumento === 'EVENTO' && doc.tipoEvento && EVENTOS_DE_CANCELAMENTO.has(doc.tipoEvento)) {
      if (!canceladas.has(doc.chaveAcesso)) resumo.canceladas++;
      canceladas.add(doc.chaveAcesso);
      const nota = porChave.get(doc.chaveAcesso);
      if (nota) nota.cancelada = true;
    }
  }
  h.notas = [...porChave.values()].sort((a, b) => (a.competencia < b.competencia ? 1 : a.competencia > b.competencia ? -1 : b.nsu - a.nsu));
  h.chavesCanceladas = [...canceladas];
  h.recebidas += resumo.recebidas;
  return resumo;
}

const MAX_PAGINAS = 80;
/** Quando não há mais documentos, a Receita pede pelo menos uma hora antes da próxima consulta. */
const ESPERA_SEM_NOVIDADE_MS = 60 * 60_000;
/**
 * O servidor de leitura (ADN) muitas vezes demora mais de 10 s para aceitar a conexão com certificado
 * e a tentativa cai por tempo esgotado. Como a leitura é só consulta, cada lote é tentado de novo
 * com uma conexão nova.
 */
const TENTATIVAS_POR_LOTE = 8;
const LIMITE_TOTAL_MS = 12 * 60_000;
const PASSAGEIRAS = new Set(['TimeoutError', 'NetworkError', 'ServerError', 'TooManyRequestsError']);

type Leitor = { fetchByNsu(p: { ultimoNsu: number; cnpjConsulta?: string; lote?: boolean }): Promise<any> };
/** Só para os testes automáticos: troca o leitor da Receita e o relógio. */
export const ganchosHistorico: { leitor?: () => Leitor; reconectar?: () => Promise<void>; agora?: () => number } = {};
const agora = (): number => (ganchosHistorico.agora ? ganchosHistorico.agora() : Date.now());
const horaBr = (ms: number): string => new Date(ms - 3 * 3_600_000).toISOString().slice(11, 16);

export interface ResultadoLeitura {
  novas: number;
  canceladas: number;
  recebidas: number;
  ilegiveis: number;
  total: number;
  completo: boolean;
  tentativas: number;
  aviso?: string;
}

/** Busca na Receita o que há de novo desde a última leitura. */
export function sincronizar(): Promise<ResultadoLeitura> {
  return emSerie(async () => {
    const empresa = store.empresa();
    if (!empresa || so(empresa.cnpj).length !== 14) throw new ErroApp('Cadastre o CNPJ da empresa antes de ler o histórico.');
    const h = store.historico();
    const total = { novas: 0, canceladas: 0, recebidas: 0, ilegiveis: 0 };
    if (h.aguardarAte && agora() < Date.parse(h.aguardarAte)) {
      return {
        ...total, total: h.notas.length, completo: true, tentativas: 0,
        aviso: `A leitura já está em dia. A Receita pede uma hora de espera antes de consultar de novo: tente depois das ${horaBr(Date.parse(h.aguardarAte))}.`,
      };
    }
    const leitor = (): Leitor => (ganchosHistorico.leitor ? ganchosHistorico.leitor() : clienteLeituraProducao());
    const reconectar = ganchosHistorico.reconectar ?? reconectarLeitura;
    const inicio = agora();
    let completo = false;
    let tentativas = 0;
    try {
      for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
        let r: any;
        for (let i = 1; ; i++) {
          tentativas++;
          try {
            r = await leitor().fetchByNsu({ ultimoNsu: h.ultimoNsu, cnpjConsulta: so(empresa.cnpj), lote: true });
            break;
          } catch (e) {
            const passageira = PASSAGEIRAS.has((e as Error)?.name);
            if (!passageira) throw e;
            await reconectar();
            if (i >= TENTATIVAS_POR_LOTE || agora() - inicio > LIMITE_TOTAL_MS) {
              throw new ErroApp(
                `A Receita não respondeu depois de ${i} tentativa(s). O servidor de leitura costuma demorar para aceitar a conexão: tente de novo em alguns minutos. O que já foi lido ficou guardado e nada foi alterado na Receita. (${mensagemErro(e)})`,
                503,
              );
            }
          }
        }
        if (r.status === 'REJEICAO') {
          throw new ErroApp(`A Receita recusou a consulta: ${r.erros.map((e: any) => `[${e.codigo}] ${e.descricao}`).join(' | ') || 'sem detalhe'}`, 502);
        }
        if (!r.documentos.length || r.ultimoNsu <= h.ultimoNsu) {
          completo = true;
          h.aguardarAte = new Date(agora() + ESPERA_SEM_NOVIDADE_MS).toISOString();
          break;
        }
        const parcial = aplicarDocumentos(h, r.documentos, empresa.cnpj);
        for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += parcial[k];
        h.ultimoNsu = Math.max(h.ultimoNsu, r.ultimoNsu);
        // Grava a cada lote: se a rede cair no meio, a próxima leitura continua de onde parou.
        h.sincronizadoEm = new Date(agora()).toISOString();
        store.salvarHistorico(h);
        await new Promise((ok) => setTimeout(ok, ganchosHistorico.leitor ? 0 : 250));
      }
    } catch (e) {
      throw e instanceof ErroApp ? e : new ErroApp(`Leitura do histórico falhou: ${mensagemErro(e)}`, 502);
    }
    h.sincronizadoEm = new Date(agora()).toISOString();
    store.salvarHistorico(h);
    return { ...total, total: h.notas.length, completo, tentativas };
  });
}

// ─── Aprendizado ─────────────────────────────────────────────────────────────

const mesesAtras = (mes: string, n: number): string => {
  const [a, m] = mes.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(a, m - 1 - n, 1));
  return d.toISOString().slice(0, 7);
};
const mediana = (v: number[]): number => {
  const o = [...v].sort((a, b) => a - b);
  const meio = Math.floor(o.length / 2);
  return o.length % 2 ? o[meio]! : Math.round(((o[meio - 1]! + o[meio]!) / 2) * 100) / 100;
};

export function aprendizado(h: Historico, modelos: readonly Modelo[], mesAtual: string) {
  const validas = h.notas.filter((n) => !n.cancelada);
  const grupos = new Map<string, NotaHistorico[]>();
  for (const n of validas) {
    if (!n.tomador) continue;
    const lista = grupos.get(n.tomador.documento) ?? [];
    lista.push(n);
    grupos.set(n.tomador.documento, lista);
  }
  const janela = new Set(Array.from({ length: 6 }, (_, i) => mesesAtras(mesAtual, i)));

  const clientes = [...grupos.entries()].map(([documento, notas]) => {
    notas.sort((a, b) => (a.competencia < b.competencia ? 1 : -1));
    const ultima = notas[0]!;
    const meses = [...new Set(notas.map((n) => n.competencia.slice(0, 7)))].sort().reverse();
    const mesesRecentes = meses.filter((m) => janela.has(m)).length;
    // Recorrente: nota em 3 dos últimos 6 meses, ou nos 2 meses mais recentes seguidos e ainda ativo.
    const doisSeguidos = meses.length >= 2 && mesesAtras(meses[0]!, 1) === meses[1] && meses[0]! >= mesesAtras(mesAtual, 1);
    const servicos = new Map<string, number>();
    for (const n of notas) servicos.set(`${n.servico.cTribNac}|${n.servico.cNBS ?? ''}`, (servicos.get(`${n.servico.cTribNac}|${n.servico.cNBS ?? ''}`) ?? 0) + 1);
    const [cTribNac, cNBS] = [...servicos.entries()].sort((a, b) => b[1] - a[1])[0]![0].split('|') as [string, string];
    const valores = notas.map((n) => n.valor);
    const comEndereco = notas.find((n) => n.tomador?.endereco);
    const comEmail = notas.find((n) => n.tomador?.email);
    return {
      documento,
      tipo: ultima.tomador!.tipo,
      nome: ultima.tomador!.nome,
      notas: notas.length,
      meses: meses.length,
      ultimaCompetencia: ultima.competencia,
      ultimoNumero: ultima.numero,
      valorUltimo: ultima.valor,
      valorMediano: mediana(valores),
      valorFixo: valores.every((v) => v === valores[0]),
      servico: { cTribNac, ...(cNBS ? { cNBS } : {}), descricao: ultima.servico.descricao },
      endereco: comEndereco?.tomador?.endereco ?? null,
      email: comEmail?.tomador?.email,
      recorrente: mesesRecentes >= 3 || doisSeguidos,
      emitidaNesteMes: meses[0] === mesAtual,
      temModelo: modelos.some((m) => m.tomador.documento === documento),
    };
  });
  clientes.sort((a, b) => Number(b.recorrente) - Number(a.recorrente) || (a.ultimaCompetencia < b.ultimaCompetencia ? 1 : -1));

  const recente = [...validas].sort((a, b) => (a.emitidaEm < b.emitidaEm ? 1 : -1))[0];
  return {
    sincronizadoEm: h.sincronizadoEm ?? null,
    total: h.notas.length,
    canceladas: h.notas.filter((n) => n.cancelada).length,
    recebidas: h.recebidas,
    clientes,
    // O que as notas mais recentes dizem sobre o regime: serve para preencher "Empresa e regime".
    regimeObservado: recente ? { ...recente.regime, pTotTribSN: recente.pTotTribSN ?? null, daNota: recente.numero, emitidaEm: recente.emitidaEm } : null,
    ultimas: h.notas.slice(0, 40),
  };
}
