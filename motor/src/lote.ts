/**
 * Emissão em lote: várias notas conferidas de uma vez e enviadas uma a uma.
 * A API nacional recebe uma DPS por chamada, então o lote é uma fila local, guardada em disco:
 * dá para parar, fechar o app e retomar do ponto em que parou, sem repetir nota.
 */
import { randomUUID } from 'node:crypto';
import * as nfse from './nfse.ts';
import { ErroApp } from './nfse.ts';
import { resolverPedido } from './conversa.ts';
import type { EntradaPedido } from './conversa.ts';
import { store } from './store.ts';
import type { ItemLote, Lote } from './store.ts';

export const MAX_ITENS_LOTE = 200;
const LOTES_GUARDADOS = 10;
const VALIDADE_PREVIA_LOTE_MS = 12 * 60 * 60_000;
const REJEICOES_SEGUIDAS = 3;
const PAUSA_ENTRE_NOTAS_MS = 300;

const so = (s: unknown): string => String(s ?? '').replace(/\D/g, '');
const semAcento = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const centavos = (v: number): number => Math.round(v * 100);
const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Descrição que cita um mês diferente do mês da competência: comum quando o texto veio de uma nota anterior. */
export function avisoMesDaDescricao(descricao: string, competencia: string): string | null {
  const texto = semAcento(descricao);
  const mesCompetencia = Number(competencia.slice(5, 7));
  const citados = new Set<number>();
  MESES.forEach((nome, i) => { if (new RegExp(`\\b${nome}\\b`).test(texto)) citados.add(i + 1); });
  for (const m of texto.matchAll(/\b(\d{1,2})\/(\d{4})\b/g)) if (Number(m[1]) >= 1 && Number(m[1]) <= 12) citados.add(Number(m[1]));
  if (!citados.size || citados.has(mesCompetencia)) return null;
  const nome = (m: number): string => (m === 3 ? 'março' : MESES[m - 1]!);
  return `A descrição cita ${[...citados].map(nome).join(' e ')} e a competência é ${nome(mesCompetencia)}: confira se é isso mesmo.`;
}

// ─── Planilha ────────────────────────────────────────────────────────────────

/** Nomes aceitos no cabeçalho, já sem acento, espaço e pontuação. */
const COLUNAS: Record<string, string[]> = {
  documento: ['documento', 'cnpj', 'cpf', 'cnpjcpf', 'cpfcnpj', 'cnpjoucpf', 'cpfoucnpj', 'documentodotomador'],
  nome: ['nome', 'razaosocial', 'razao', 'cliente', 'tomador', 'nomedotomador'],
  valor: ['valor', 'valordoservico', 'valorservico', 'preco', 'total'],
  descricao: ['descricao', 'descricaodoservico', 'servico', 'discriminacao'],
  competencia: ['competencia', 'data', 'datadecompetencia', 'mes'],
  cTribNac: ['codigo', 'codigodetributacao', 'codigotributacao', 'ctribnac', 'codigodeservico', 'codigoservico', 'codigodetributacaonacional'],
  cNBS: ['nbs', 'cnbs'],
  email: ['email', 'emaildotomador'],
  cep: ['cep'],
  codMunicipio: ['municipio', 'ibge', 'codigoibge', 'codmunicipio', 'codigodomunicipio', 'municipioibge'],
  logradouro: ['logradouro', 'endereco', 'rua'],
  numero: ['numero', 'num'],
  bairro: ['bairro'],
  complemento: ['complemento'],
};

export const MODELO_PLANILHA = 'documento\tnome\tvalor\tdescricao\tcompetencia\tcodigo';

/** Quebra um texto colado da planilha (tabulação) ou de um CSV (ponto e vírgula ou vírgula, com aspas). */
function linhasDaPlanilha(texto: string): string[][] {
  const limpo = texto.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const primeira = limpo.split('\n').find((l) => l.trim()) ?? '';
  const conta = (c: string): number => primeira.split(c).length - 1;
  const sep = conta('\t') > 0 ? '\t' : conta(';') >= conta(',') && conta(';') > 0 ? ';' : ',';
  const linhas: string[][] = [];
  let campo = '';
  let linha: string[] = [];
  let aspas = false;
  for (let i = 0; i < limpo.length; i++) {
    const c = limpo[i]!;
    if (aspas) {
      if (c === '"' && limpo[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"' && campo === '') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n') { linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
    else campo += c;
  }
  if (campo !== '' || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.map((l) => l.map((x) => x.trim())).filter((l) => l.some((x) => x !== ''));
}

/** "1.234,56", "R$ 1234,5" e "1234.56" viram número; o resto vira NaN. */
function valorDaPlanilha(texto: string): number {
  const t = texto.replace(/[R$\s]/g, '');
  if (!t) return NaN;
  return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
}

/** Aceita AAAA-MM-DD, DD/MM/AAAA, MM/AAAA e AAAA-MM. Mês sem dia vira hoje (mês corrente) ou o último dia do mês. */
function competenciaDaPlanilha(texto: string, hoje: string): string | undefined {
  const t = texto.trim();
  if (!t) return undefined;
  let m: RegExpExecArray | null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t))) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const mes = (m = /^(\d{1,2})\/(\d{4})$/.exec(t)) ? `${m[2]}-${m[1]!.padStart(2, '0')}` : (m = /^(\d{4})-(\d{1,2})$/.exec(t)) ? `${m[1]}-${m[2]!.padStart(2, '0')}` : '';
  if (!mes) return t; // deixa a validação do pedido explicar o formato
  if (mes === hoje.slice(0, 7)) return hoje;
  const ultimoDia = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).getUTCDate();
  return `${mes}-${String(ultimoDia).padStart(2, '0')}`;
}

export interface LinhaPlanilha {
  linha: number;
  entrada?: EntradaPedido;
  erro?: string;
}

/** Lê a planilha e devolve uma entrada de pedido por linha. Cliente já conhecido só precisa de documento e valor. */
export function lerPlanilha(texto: string): LinhaPlanilha[] {
  const linhas = linhasDaPlanilha(String(texto ?? ''));
  if (linhas.length < 2) throw new ErroApp('A planilha precisa de uma linha de cabeçalho e pelo menos uma linha de nota.');
  const cabecalho = linhas[0]!.map((c) => semAcento(c).replace(/[^a-z0-9]/g, ''));
  const indice: Record<string, number> = {};
  for (const [campo, nomes] of Object.entries(COLUNAS)) {
    const i = cabecalho.findIndex((c) => nomes.includes(c));
    if (i >= 0) indice[campo] = i;
  }
  if (indice.documento === undefined) {
    throw new ErroApp(`Não achei a coluna do documento. A primeira linha precisa ter os nomes das colunas, por exemplo: ${MODELO_PLANILHA.replace(/\t/g, ' | ')}.`);
  }
  if (linhas.length - 1 > MAX_ITENS_LOTE) throw new ErroApp(`A planilha tem ${linhas.length - 1} linhas; o limite por lote é ${MAX_ITENS_LOTE}. Divida em mais de um lote.`);

  const hoje = nfse.hojeBrasilia();
  const historico = store.historico().notas;
  const modelos = store.modelos();
  return linhas.slice(1).map((celulas, i): LinhaPlanilha => {
    const linha = i + 2;
    const v = (campo: string): string => (indice[campo] === undefined ? '' : (celulas[indice[campo]!] ?? ''));
    const documento = so(v('documento'));
    if (documento.length !== 11 && documento.length !== 14) return { linha, erro: 'Documento do tomador deve ser CPF (11 dígitos) ou CNPJ (14 dígitos).' };
    const conhecido = historico.some((n) => !n.cancelada && n.tomador?.documento === documento) || modelos.some((m) => m.tomador.documento === documento);
    const valorTexto = v('valor');
    const valor = valorDaPlanilha(valorTexto);
    if (valorTexto && !Number.isFinite(valor)) return { linha, erro: `Não entendi o valor "${valorTexto}". Use 1234,56.` };
    const endereco = Object.fromEntries(['cep', 'codMunicipio', 'logradouro', 'numero', 'bairro', 'complemento'].map((c) => [c, v(c)]).filter(([, x]) => x));
    const tomador = {
      documento,
      ...(v('nome') ? { nome: v('nome') } : {}),
      ...(v('email') ? { email: v('email') } : {}),
      ...(Object.keys(endereco).length ? { endereco } : {}),
    };
    const servico = { ...(so(v('cTribNac')) ? { cTribNac: so(v('cTribNac')) } : {}), ...(so(v('cNBS')) ? { cNBS: so(v('cNBS')) } : {}) };
    const competencia = competenciaDaPlanilha(v('competencia'), hoje);
    return {
      linha,
      entrada: {
        ...(conhecido ? { clienteDocumento: documento } : {}),
        tomador: tomador as EntradaPedido['tomador'],
        ...(Object.keys(servico).length ? { servico } : {}),
        ...(v('descricao') ? { descricao: v('descricao') } : {}),
        ...(Number.isFinite(valor) ? { valor } : {}),
        ...(competencia ? { competencia } : {}),
      },
    };
  });
}

/** A planilha como linhas para a grade da tela, que a pessoa ainda pode ajustar antes da prévia. */
export function gradeDaPlanilha(texto: unknown) {
  return lerPlanilha(String(texto ?? '')).map((l) => ({
    linha: l.linha,
    ...(l.erro ? { erro: l.erro } : {}),
    conhecido: Boolean(l.entrada?.clienteDocumento),
    ...(l.entrada ? { entrada: l.entrada } : {}),
  }));
}

// ─── Lote guardado ───────────────────────────────────────────────────────────

function acharLote(id: unknown): Lote {
  const lote = store.lotes().find((l) => l.id === String(id));
  if (!lote) throw new ErroApp('Lote não encontrado. Monte a prévia do lote de novo.', 404);
  return lote;
}

function salvarLote(lote: Lote): void {
  const outros = store.lotes().filter((l) => l.id !== lote.id);
  store.salvarLotes([lote, ...outros].slice(0, LOTES_GUARDADOS));
}

/** O lote como a tela e a conversa mostram: sem o pedido completo de cada linha, com os totais prontos. */
export function verLote(lote: Lote) {
  const soma = (itens: ItemLote[]): number => centavos(itens.reduce((t, i) => t + (i.valor ?? 0), 0)) / 100;
  const em = (...estados: ItemLote['estado'][]): ItemLote[] => lote.itens.filter((i) => estados.includes(i.estado));
  const selecionadas = lote.itens.filter((i) => i.incluir);
  const restantes = selecionadas.filter((i) => i.estado === 'pronto');
  return {
    loteId: lote.id,
    ambiente: lote.ambiente,
    ambienteNome: nfse.NOMES_AMBIENTE[lote.ambiente],
    notaReal: lote.ambiente === 'producao',
    origem: lote.origem,
    situacao: lote.situacao,
    criadoEm: lote.criadoEm,
    ...(lote.mensagem ? { mensagem: lote.mensagem } : {}),
    totais: {
      linhas: lote.itens.length,
      comErro: em('invalido').length,
      duplicadas: lote.itens.filter((i) => i.duplicada && !i.erro).length,
      selecionadas: selecionadas.length,
      valorSelecionado: soma(selecionadas),
      autorizadas: em('autorizada').length,
      valorAutorizado: soma(em('autorizada')),
      rejeitadas: em('rejeitada').length,
      pendentes: em('pendente').length,
      puladas: em('pulado').length,
      aVerificar: em('verificar').length,
      restantes: restantes.length,
    },
    itens: lote.itens.map(({ pedido: _pedido, confere: _confere, ...resto }) => resto),
  };
}

/** Lote que começou a ser emitido e não terminou: a tela oferece retomar. */
export function loteAberto(amb: unknown) {
  const ambiente = nfse.exigirAmbiente(amb);
  const lote = store.lotes().find((l) => l.ambiente === ambiente && (l.situacao === 'emitindo' || l.situacao === 'interrompido'));
  return lote ? verLote(lote) : null;
}

// ─── Prévia do lote ──────────────────────────────────────────────────────────

export interface EntradaLote {
  /** Todas as notas mensais que ainda faltam no mês. */
  mensais?: boolean;
  /** Texto colado da planilha ou conteúdo de um CSV. */
  planilha?: string;
  /** Pedidos montados na conversa. */
  itens?: EntradaPedido[];
  /** AAAA-MM-DD: vale para as mensais e para as linhas sem competência própria. */
  competencia?: string;
}

/** Monta e valida todas as linhas SEM enviar nada. Linha com erro fica no lote, marcada, e não é emitida. */
export async function previaLote(ambBruto: unknown, e: EntradaLote) {
  const amb = nfse.exigirAmbiente(ambBruto);
  const problemas = nfse.validarEmpresa(store.empresa());
  if (problemas.length) throw new ErroApp(`Complete os dados da empresa antes de emitir: ${problemas.join(' ')}`);
  const hoje = nfse.hojeBrasilia();
  const competenciaPadrao = e.competencia ?? hoje;

  type Bruto = { origem: string; pedido?: Record<string, unknown>; erro?: string; avisos?: string[] };
  const brutos: Bruto[] = [];
  let origem: Lote['origem'];
  const resolver = (rotulo: string, entrada: EntradaPedido): Bruto => {
    try {
      const r = resolverPedido({ ...entrada, competencia: entrada.competencia ?? competenciaPadrao });
      return { origem: `${rotulo}${r.origem === 'dados informados na conversa' ? '' : ` · ${r.origem}`}`, pedido: r.pedido };
    } catch (erro) {
      return { origem: rotulo, erro: nfse.mensagemErro(erro) };
    }
  };

  if (e.mensais) {
    origem = 'mensais';
    const pendentes = nfse.pendencias(amb, competenciaPadrao.slice(0, 7));
    if (!pendentes.length) throw new ErroApp(`Nenhuma nota mensal pendente em ${competenciaPadrao.slice(5, 7)}/${competenciaPadrao.slice(0, 4)} neste ambiente.`, 404);
    for (const m of pendentes) brutos.push({ origem: `modelo "${m.nome}"`, pedido: nfse.pedidoDoModelo(m.id, { competencia: competenciaPadrao }) as unknown as Record<string, unknown> });
  } else if (e.planilha !== undefined) {
    origem = 'planilha';
    for (const l of lerPlanilha(e.planilha)) brutos.push(l.entrada ? resolver(`planilha, linha ${l.linha}`, l.entrada) : { origem: `planilha, linha ${l.linha}`, erro: l.erro ?? 'Linha inválida.' });
  } else if (Array.isArray(e.itens) && e.itens.length) {
    origem = 'lista';
    if (e.itens.length > MAX_ITENS_LOTE) throw new ErroApp(`O limite por lote é ${MAX_ITENS_LOTE} notas.`);
    e.itens.forEach((item, i) => brutos.push(resolver(`item ${i + 1}`, item)));
  } else {
    throw new ErroApp('Informe o que entra no lote: as mensais do mês, uma planilha ou uma lista de notas.');
  }

  const itens: ItemLote[] = [];
  const vistos = new Map<string, number>();
  for (const [i, b] of brutos.entries()) {
    const n = i + 1;
    const item: ItemLote = { n, origem: b.origem, avisos: [...(b.avisos ?? [])], duplicada: false, incluir: false, estado: 'invalido' };
    try {
      if (b.erro || !b.pedido) throw new ErroApp(b.erro ?? 'Linha sem dados.');
      const pedido = nfse.normalizarPedido(b.pedido);
      const p = await nfse.previa(amb, pedido);
      const chave = `${pedido.tomador.documento}|${pedido.competencia.slice(0, 7)}`;
      const outra = vistos.get(chave);
      const mes = avisoMesDaDescricao(p.resumo.descricao, pedido.competencia);
      if (mes) item.avisos.push(mes);
      if (outra !== undefined) item.avisos.push(`A linha ${outra} deste lote já é para este tomador neste mês.`);
      else vistos.set(chave, n);
      Object.assign(item, {
        pedido,
        confere: p.confere,
        tomadorNome: pedido.tomador.nome,
        tomadorDocumento: pedido.tomador.documento,
        descricao: p.resumo.descricao,
        valor: pedido.valor,
        competencia: pedido.competencia,
        avisos: [...item.avisos, ...p.avisos],
        duplicada: p.duplicada || outra !== undefined,
        estado: 'pronto',
      } satisfies Partial<ItemLote>);
      item.incluir = !item.duplicada;
    } catch (erro) {
      item.erro = nfse.mensagemErro(erro);
    }
    itens.push(item);
  }

  const lote: Lote = { id: randomUUID(), ambiente: amb, origem, criadoEm: new Date().toISOString(), situacao: 'previa', itens };
  salvarLote(lote);
  return verLote(lote);
}

// ─── Emissão do lote ─────────────────────────────────────────────────────────

export interface OpcoesEmissaoLote {
  /** Números das linhas a emitir. Padrão: todas as válidas que não são duplicadas. */
  itens?: number[];
  /** Linhas duplicadas que a pessoa confirmou emitir mesmo assim. */
  permitirDuplicadas?: number[];
  /** Quantidade e total que a pessoa viu e confirmou: o motor só começa se baterem com a seleção. */
  quantidade?: number;
  total?: number;
  /** Quantas notas enviar nesta chamada (a tela usa 1 para mostrar o andamento). Padrão: todas. */
  max?: number;
}

const pausa = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function fixarSelecao(lote: Lote, o: OpcoesEmissaoLote): void {
  if (Date.now() - Date.parse(lote.criadoEm) > VALIDADE_PREVIA_LOTE_MS) throw new ErroApp('A prévia deste lote é antiga. Monte a prévia do lote de novo.', 409);
  const validos = lote.itens.filter((i) => i.estado === 'pronto');
  const permitidas = new Set((o.permitirDuplicadas ?? []).map(Number));
  const pedidos = o.itens ? new Set(o.itens.map(Number)) : new Set(validos.filter((i) => !i.duplicada || permitidas.has(i.n)).map((i) => i.n));
  for (const n of pedidos) {
    const item = lote.itens.find((i) => i.n === n);
    if (!item) throw new ErroApp(`O lote não tem a linha ${n}.`);
    if (item.estado !== 'pronto') throw new ErroApp(`A linha ${n} tem erro e não pode ser emitida: ${(item.erro ?? item.estado).replace(/\.$/, '')}.`);
    if (item.duplicada && !permitidas.has(n)) throw new ErroApp(`A linha ${n} é para um tomador que já tem nota no mês. Tire a linha do lote ou confirme a emissão duplicada.`, 409);
  }
  if (!pedidos.size) throw new ErroApp('Nenhuma linha selecionada para emitir.');
  const selecionados = lote.itens.filter((i) => pedidos.has(i.n));
  const total = selecionados.reduce((t, i) => t + centavos(i.valor ?? 0), 0);
  if (o.quantidade !== selecionados.length || o.total === undefined || centavos(Number(o.total)) !== total) {
    throw new ErroApp(`A confirmação não bate com o lote: são ${selecionados.length} nota(s), no total de R$ ${(total / 100).toFixed(2).replace('.', ',')}. Confirme esses números para emitir.`, 409);
  }
  for (const item of lote.itens) {
    item.incluir = pedidos.has(item.n);
    if (item.incluir && item.duplicada) item.permitirDuplicada = true;
  }
  lote.situacao = 'emitindo';
  lote.iniciadoEm = new Date().toISOString();
}

/** Envia as linhas selecionadas, uma a uma. Para no primeiro sinal de problema geral, sem repetir nota. */
export async function emitirLote(loteId: unknown, o: OpcoesEmissaoLote = {}) {
  const lote = acharLote(loteId);
  if (lote.situacao === 'descartado') throw new ErroApp('Este lote foi descartado. Monte a prévia do lote de novo.', 409);
  if (lote.situacao === 'concluido') return verLote(lote);
  if (lote.situacao === 'previa') fixarSelecao(lote, o);
  else lote.situacao = 'emitindo';
  delete lote.mensagem;

  // Linha que ficou "enviando" é de um envio interrompido (app fechado no meio): não reenviar sem conferir.
  for (const item of lote.itens) {
    if (item.estado === 'enviando') {
      item.estado = 'verificar';
      item.mensagem = 'O envio desta nota foi interrompido. Confira em "Notas e clientes" se ela saiu antes de emitir de novo.';
    }
  }
  salvarLote(lote);

  const parar = (mensagem: string): void => {
    lote.situacao = 'interrompido';
    lote.mensagem = mensagem;
  };
  const limite = o.max && o.max > 0 ? Math.floor(o.max) : Infinity;
  let enviadas = 0;
  for (const item of lote.itens) {
    if (!item.incluir || item.estado !== 'pronto') continue;
    if (enviadas >= limite) break;
    if (enviadas > 0) await pausa(PAUSA_ENTRE_NOTAS_MS);
    item.estado = 'enviando';
    salvarLote(lote);
    try {
      const p = await nfse.previa(lote.ambiente, item.pedido);
      if (p.confere !== item.confere) {
        item.estado = 'pronto';
        parar('Os dados da empresa ou do ambiente mudaram desde a prévia do lote. Nada mais foi enviado: monte a prévia do lote de novo.');
        break;
      }
      if (p.duplicada && !item.permitirDuplicada) {
        item.estado = 'pulado';
        item.mensagem = p.avisos.find((a) => a.startsWith('Já existe')) ?? 'Já existe nota para este tomador no mês.';
        salvarLote(lote);
        continue;
      }
      const nota = await nfse.emitir(p.previaId, { permitirDuplicada: item.permitirDuplicada === true });
      enviadas++;
      item.estado = nota.status === 'cancelada' ? 'rejeitada' : nota.status;
      item.notaId = nota.id;
      if (nota.numeroNfse) item.numeroNfse = nota.numeroNfse;
      if (nota.chaveAcesso) item.chaveAcesso = nota.chaveAcesso;
      if (nota.mensagem) item.mensagem = nota.mensagem;
      else delete item.mensagem;
      salvarLote(lote);
      if (item.estado === 'pendente') {
        parar(`A Receita respondeu com erro transitório na linha ${item.n}. A nota ficou guardada para reenvio; confira em "Notas e clientes" e retome o lote depois.`);
        break;
      }
      const processadas = lote.itens.filter((i) => i.incluir && ['autorizada', 'rejeitada'].includes(i.estado));
      if (processadas.length >= REJEICOES_SEGUIDAS && processadas.slice(-REJEICOES_SEGUIDAS).every((i) => i.estado === 'rejeitada')) {
        parar(`${REJEICOES_SEGUIDAS} rejeições seguidas. Parei o lote para você conferir o motivo antes de continuar.`);
        break;
      }
    } catch (erro) {
      // Falha antes de sair (numeração, certificado, rede): nada foi enviado nesta linha.
      item.estado = 'pronto';
      parar(`Parei na linha ${item.n} sem enviar: ${nfse.mensagemErro(erro)}`);
      break;
    }
  }

  if (lote.situacao === 'emitindo' && !lote.itens.some((i) => i.incluir && i.estado === 'pronto')) {
    lote.situacao = 'concluido';
    lote.concluidoEm = new Date().toISOString();
  }
  salvarLote(lote);
  return verLote(lote);
}

/** Desiste do que falta em um lote. As notas já emitidas continuam valendo. */
export function descartarLote(loteId: unknown) {
  const lote = acharLote(loteId);
  if (lote.situacao !== 'concluido') lote.situacao = 'descartado';
  salvarLote(lote);
  return verLote(lote);
}

export function consultarLote(loteId: unknown) {
  return verLote(acharLote(loteId));
}
