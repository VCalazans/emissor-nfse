/**
 * Persistência em arquivos JSON dentro de data/. Simples de propósito: um usuário, uma máquina.
 * Toda gravação é atômica (arquivo temporário + rename) para não corromper em queda de energia.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { env, RAIZ } from './env.ts';

export type AmbienteApp = 'simulado' | 'homologacao' | 'producao';

export interface Empresa {
  cnpj: string;
  razaoSocial: string;
  /** Código IBGE (7 dígitos) do município do prestador. */
  codMunicipio: string;
  email?: string;
  regime: {
    /** 2 = MEI, 3 = ME/EPP do Simples Nacional. (1 = não optante: fora do escopo deste app.) */
    opSimpNac: '2' | '3';
    /** Só para ME/EPP. 1 = federais e municipal pelo SN. */
    regApTribSN?: '1' | '2' | '3';
    /** 0 = nenhum regime especial. */
    regEspTrib: string;
  };
  /** Série própria do aplicativo: 1 a 49999. */
  serie: string;
  /** % aproximado dos tributos (Simples) que vai na nota. Obrigatório para ME/EPP; null bloqueia a emissão. */
  pTotTribSN: number | null;
  /** RBT12 informado à mão, para quando as notas lidas não cobrem 12 meses. */
  rbt12Manual?: number | null;
  /** Meta de faturamento mensal, usada na projeção. */
  metaMensal?: number | null;
}

export interface Endereco {
  codMunicipio: string;
  cep: string;
  logradouro: string;
  numero: string;
  bairro: string;
  complemento?: string;
}

export interface Tomador {
  tipo: 'CNPJ' | 'CPF';
  documento: string;
  nome: string;
  email?: string;
  endereco?: Endereco | null;
}

export interface Servico {
  /** Código de Tributação Nacional, 6 dígitos (ex.: 010101). */
  cTribNac: string;
  cNBS?: string;
  /** Aceita {competencia}, {mes} e {ano}. */
  descricao: string;
}

export interface Modelo {
  id: string;
  nome: string;
  tomador: Tomador;
  servico: Servico;
  valor: number;
  recorrencia: 'mensal' | null;
}

export type StatusNota = 'autorizada' | 'cancelada' | 'pendente' | 'rejeitada';

export interface Nota {
  id: string;
  ambiente: AmbienteApp;
  layout: string;
  modeloId?: string;
  serie: string;
  nDPS?: string;
  idDps?: string;
  chaveAcesso?: string;
  numeroNfse?: string;
  tomadorNome: string;
  tomadorDocumento: string;
  descricao: string;
  valor: number;
  /** AAAA-MM-DD */
  competencia: string;
  criadaEm: string;
  status: StatusNota;
  /** Mensagem da Receita (rejeição) ou do erro transitório (pendente). */
  mensagem?: string;
  canceladaEm?: string;
}

/** NFS-e emitida pela empresa, lida da Receita (por qualquer canal de emissão). */
export interface NotaHistorico {
  chave: string;
  numero: string;
  emitidaEm: string;
  /** AAAA-MM-DD */
  competencia: string;
  tomador: Tomador | null;
  servico: Servico;
  valor: number;
  serie: string;
  nDPS: string;
  regime: { opSimpNac: string; regApTribSN?: string; regEspTrib: string };
  pTotTribSN?: number;
  cancelada: boolean;
  nsu: number;
}

export interface Historico {
  /** Cursor da distribuição no ADN: a próxima leitura continua daqui. */
  ultimoNsu: number;
  sincronizadoEm?: string;
  /** Quando a leitura fica em dia, a Receita pede uma hora de espera antes da próxima consulta. */
  aguardarAte?: string;
  /** Notas em que a empresa é tomadora (só contadas). */
  recebidas: number;
  chavesCanceladas: string[];
  notas: NotaHistorico[];
}

/** Uma linha de um lote de emissão. */
export interface ItemLote {
  /** Posição no lote, a partir de 1. */
  n: number;
  /** De onde veio: modelo, cliente conhecido, linha da planilha. */
  origem: string;
  /** Pedido já validado; ausente quando a linha tem erro. */
  pedido?: unknown;
  /** Impressão digital da prévia desta linha: a emissão só segue se continuar igual. */
  confere?: string;
  tomadorNome?: string;
  tomadorDocumento?: string;
  descricao?: string;
  valor?: number;
  competencia?: string;
  avisos: string[];
  erro?: string;
  /** Já existe nota para o tomador no mês, na Receita, no app ou em outra linha do lote. */
  duplicada: boolean;
  incluir: boolean;
  permitirDuplicada?: boolean;
  estado: 'pronto' | 'invalido' | 'enviando' | 'verificar' | 'pulado' | 'autorizada' | 'pendente' | 'rejeitada';
  notaId?: string;
  numeroNfse?: string;
  chaveAcesso?: string;
  mensagem?: string;
}

/** Fila local de emissão: a API nacional recebe uma DPS por chamada. */
export interface Lote {
  id: string;
  ambiente: AmbienteApp;
  origem: 'mensais' | 'planilha' | 'lista';
  criadoEm: string;
  iniciadoEm?: string;
  concluidoEm?: string;
  situacao: 'previa' | 'emitindo' | 'interrompido' | 'concluido' | 'descartado';
  mensagem?: string;
  itens: ItemLote[];
}

const DATA = env.dataDir;
const EXEMPLO = resolve(RAIZ, 'data-exemplo');

/** Cria data/ na primeira execução a partir de data-exemplo/. */
export function prepararDados(): void {
  if (!existsSync(DATA)) {
    mkdirSync(DATA, { recursive: true });
    if (existsSync(EXEMPLO)) cpSync(EXEMPLO, DATA, { recursive: true });
  }
  mkdirSync(join(DATA, 'notas'), { recursive: true });
}

function ler<T>(arquivo: string, padrao: T): T {
  const caminho = join(DATA, arquivo);
  if (!existsSync(caminho)) return padrao;
  return JSON.parse(readFileSync(caminho, 'utf8')) as T;
}

function gravar(arquivo: string, valor: unknown): void {
  const caminho = join(DATA, arquivo);
  const tmp = `${caminho}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(valor, null, 2)}\n`, 'utf8');
  renameSync(tmp, caminho);
}

export const store = {
  empresa: (): Empresa | null => ler<Empresa | null>('empresa.json', null),
  salvarEmpresa: (e: Empresa): void => gravar('empresa.json', e),

  modelos: (): Modelo[] => ler<Modelo[]>('modelos.json', []),
  salvarModelos: (m: Modelo[]): void => gravar('modelos.json', m),

  notas: (): Nota[] => ler<Nota[]>('notas.json', []),
  salvarNotas: (n: Nota[]): void => gravar('notas.json', n),

  /** Último nDPS usado, por "ambiente|cnpj|serie". */
  contadores: (): Record<string, number> => ler<Record<string, number>>('contador.json', {}),
  salvarContadores: (c: Record<string, number>): void => gravar('contador.json', c),

  /** Envios com erro transitório aguardando reenvio (formato da biblioteca). */
  pendentes: (): unknown[] => ler<unknown[]>('pendentes.json', []),
  salvarPendentes: (p: unknown[]): void => gravar('pendentes.json', p),

  historico: (): Historico => ({ ultimoNsu: 0, recebidas: 0, chavesCanceladas: [], notas: [], ...ler<Partial<Historico>>('historico.json', {}) }),
  salvarHistorico: (h: Historico): void => gravar('historico.json', h),

  /** Lotes de emissão, do mais novo para o mais antigo. */
  lotes: (): Lote[] => ler<Lote[]>('lotes.json', []),
  salvarLotes: (l: Lote[]): void => gravar('lotes.json', l),

  caminhoArquivoNota: (nome: string): string => join(DATA, 'notas', nome),
};

/** Fila única: emissões, cancelamentos e gravações acontecem uma de cada vez. */
let fila: Promise<unknown> = Promise.resolve();
export function emSerie<T>(fn: () => Promise<T>): Promise<T> {
  const proxima = fila.then(fn, fn);
  fila = proxima.catch(() => undefined);
  return proxima;
}
