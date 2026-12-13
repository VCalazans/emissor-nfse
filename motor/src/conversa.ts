/**
 * Apoio ao uso por conversa (servidor MCP): monta um pedido a partir de uma nota já emitida,
 * de um cliente conhecido ou de um modelo, procura notas e entrega arquivos.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gerarDanfse, parseNfseXml } from 'open-nfse';
import { ErroApp, hojeBrasilia, mensagemErro } from './nfse.ts';
import { store } from './store.ts';
import type { NotaHistorico, Servico, Tomador } from './store.ts';

const so = (s: unknown): string => String(s ?? '').replace(/\D/g, '');
const semAcento = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Acha uma nota do histórico pelo número da NFS-e ou pela chave de acesso (50 caracteres). */
export function acharNoHistorico(ref: unknown): NotaHistorico {
  const r = String(ref ?? '').trim();
  const notas = store.historico().notas;
  const porChave = notas.find((n) => n.chave === r);
  if (porChave) return porChave;
  const porNumero = notas.filter((n) => so(n.numero) !== '' && Number(so(n.numero)) === Number(so(r)));
  if (porNumero.length === 1) return porNumero[0]!;
  if (porNumero.length > 1) throw new ErroApp(`Há ${porNumero.length} notas com o número ${r} no histórico. Informe a chave de acesso.`);
  throw new ErroApp(`Não achei a nota "${r}" no histórico lido da Receita. Se ela é recente, leia a Receita de novo (nfse_ler_receita).`, 404);
}

export interface EntradaPedido {
  copiarDeNota?: string;
  clienteDocumento?: string;
  modeloId?: string;
  tomador?: Partial<Tomador>;
  servico?: Partial<Servico>;
  valor?: number;
  competencia?: string;
  descricao?: string;
}

/**
 * Junta a base (nota copiada, cliente conhecido ou modelo) com o que foi informado por cima.
 * Devolve o pedido bruto; a validação completa é feita na prévia.
 */
export function resolverPedido(e: EntradaPedido): { pedido: Record<string, unknown>; origem: string } {
  let tomador: Partial<Tomador> | undefined;
  let servico: Partial<Servico> | undefined;
  let valor: number | undefined;
  let modeloId: string | undefined;
  let origem = 'dados informados na conversa';

  if (e.copiarDeNota) {
    const n = acharNoHistorico(e.copiarDeNota);
    if (!n.tomador) throw new ErroApp(`A nota ${n.numero} não tem tomador identificado; informe o tomador.`);
    tomador = n.tomador;
    servico = n.servico;
    valor = n.valor;
    origem = `cópia da NFS-e nº ${n.numero}, competência ${n.competencia}${n.cancelada ? ' (nota CANCELADA)' : ''}`;
  } else if (e.clienteDocumento) {
    const doc = so(e.clienteDocumento);
    const ultima = store
      .historico()
      .notas.filter((n) => !n.cancelada && n.tomador?.documento === doc)
      .sort((a, b) => (a.competencia < b.competencia ? 1 : -1))[0];
    const modelo = store.modelos().find((m) => m.tomador.documento === doc);
    if (ultima?.tomador) {
      tomador = ultima.tomador;
      servico = ultima.servico;
      valor = ultima.valor;
      origem = `última nota deste cliente: NFS-e nº ${ultima.numero}, competência ${ultima.competencia}`;
    } else if (modelo) {
      ({ tomador, servico, valor } = modelo);
      modeloId = modelo.id;
      origem = `modelo "${modelo.nome}"`;
    } else {
      throw new ErroApp(`Não conheço cliente com o documento ${doc}: nenhuma nota no histórico nem modelo salvo.`, 404);
    }
  } else if (e.modeloId) {
    const modelo = store.modelos().find((m) => m.id === e.modeloId);
    if (!modelo) throw new ErroApp(`Modelo "${e.modeloId}" não existe. Modelos: ${store.modelos().map((m) => m.id).join(', ') || 'nenhum'}.`, 404);
    ({ tomador, servico, valor } = modelo);
    modeloId = modelo.id;
    origem = `modelo "${modelo.nome}"`;
  }

  // Se a base não traz endereço do tomador, aproveita o de outra nota do mesmo cliente.
  const docBase = so(e.tomador?.documento ?? tomador?.documento);
  if (docBase && !tomador?.endereco && !e.tomador?.endereco) {
    const comEndereco = store.historico().notas.find((n) => n.tomador?.documento === docBase && n.tomador.endereco);
    if (comEndereco?.tomador?.endereco) tomador = { ...tomador, endereco: comEndereco.tomador.endereco };
  }

  return {
    origem,
    pedido: {
      ...(modeloId ? { modeloId } : {}),
      tomador: { ...tomador, ...e.tomador },
      servico: { ...servico, ...e.servico, ...(e.descricao ? { descricao: e.descricao } : {}) },
      valor: e.valor ?? valor,
      competencia: e.competencia ?? hojeBrasilia(),
    },
  };
}

/** Procura notas no histórico lido da Receita. Texto livre casa com nome, documento, descrição ou número. */
export function buscarNotas(f: { busca?: string; de?: string; ate?: string; limite?: number; incluirCanceladas?: boolean }) {
  const termo = f.busca ? semAcento(f.busca) : '';
  const digitos = so(f.busca);
  const todas = store.historico().notas.filter((n) => {
    if (!f.incluirCanceladas && n.cancelada) return false;
    const mes = n.competencia.slice(0, 7);
    if (f.de && mes < f.de.slice(0, 7)) return false;
    if (f.ate && mes > f.ate.slice(0, 7)) return false;
    if (!termo) return true;
    return (
      semAcento(n.tomador?.nome ?? '').includes(termo) ||
      semAcento(n.servico.descricao).includes(termo) ||
      (digitos !== '' && ((n.tomador?.documento ?? '').includes(digitos) || Number(so(n.numero)) === Number(digitos)))
    );
  });
  const limite = Math.min(Math.max(f.limite ?? 20, 1), 100);
  return {
    encontradas: todas.length,
    mostrando: Math.min(todas.length, limite),
    notas: todas.slice(0, limite).map((n) => ({
      numero: n.numero,
      chave: n.chave,
      competencia: n.competencia,
      emitidaEm: n.emitidaEm,
      cancelada: n.cancelada,
      valor: n.valor,
      tomador: n.tomador,
      servico: n.servico,
    })),
  };
}

/** Resolve número ou chave para a chave de acesso, olhando as notas emitidas pelo app e o histórico. */
export function resolverNota(ref: unknown): { chave: string; numero: string; cancelada: boolean } {
  const r = String(ref ?? '').trim();
  const doApp = store.notas().find((n) => n.ambiente === 'producao' && n.chaveAcesso && (n.chaveAcesso === r || (n.numeroNfse && so(r) !== '' && r.length < 20 && Number(so(n.numeroNfse)) === Number(so(r)))));
  if (doApp?.chaveAcesso) return { chave: doApp.chaveAcesso, numero: doApp.numeroNfse ?? '', cancelada: doApp.status === 'cancelada' };
  const n = acharNoHistorico(r);
  return { chave: n.chave, numero: n.numero, cancelada: n.cancelada };
}

/** Caminho local do XML ou do DANFSe (PDF) de uma nota do histórico ou emitida pelo app. */
export async function arquivoDaNota(ref: unknown, tipo: unknown): Promise<{ caminho: string; numero: string; chave: string }> {
  const { chave, numero, cancelada } = resolverNota(ref);
  const xml = store.caminhoArquivoNota(`${chave}.xml`);
  if (!existsSync(xml)) throw new ErroApp('O XML desta nota não está guardado neste computador. Leia a Receita de novo.', 404);
  if (tipo !== 'pdf') return { caminho: xml, numero, chave };
  const pdf = store.caminhoArquivoNota(`${chave}.pdf`);
  if (!existsSync(pdf)) {
    try {
      writeFileSync(pdf, await gerarDanfse(parseNfseXml(readFileSync(xml, 'utf8')), cancelada ? { situacao: 'cancelada' } : {}));
    } catch (e) {
      throw new ErroApp(`Não consegui gerar o DANFSe a partir do XML: ${mensagemErro(e)}. O PDF oficial pode ser baixado no portal.`, 500);
    }
  }
  return { caminho: pdf, numero, chave };
}
