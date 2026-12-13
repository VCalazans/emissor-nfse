/**
 * Núcleo do app: prévia, emissão, cancelamento, DANFSe e reenvio.
 * Fala com a Receita (Sefin Nacional) pela biblioteca open-nfse, fixada em versão exata no package.json.
 *
 * Regras de segurança deste arquivo:
 *  - nada é enviado sem uma prévia anterior (emitir só aceita o id de uma prévia);
 *  - Produção exige NFSE_PERMITIR_PRODUCAO=true no .env;
 *  - toda nota é registrada como "pendente" ANTES do envio, para nunca perder o rastro de um número usado.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  Ambiente,
  buildDps,
  buildDpsId,
  buildDpsXml,
  CertificateError,
  ExpiredCertificateError,
  gerarDanfse,
  InvalidCertificatePasswordError,
  NfseClient,
  parseNfseXml,
  parsePfx,
  ReceitaRejectionError,
  TipoAmbiente,
  UnreadableAuthorizedNfseError,
  validateDpsXml,
  XsdValidationError,
} from 'open-nfse';
import type { NFSe, PendingEvent, RetryStore } from 'open-nfse';
import { NfseClientFake } from 'open-nfse/testing';
import { env, gravarConfigLocal, lerConfigLocal } from './env.ts';
import type { LayoutNfse } from './env.ts';
import { emSerie, store } from './store.ts';
import type { AmbienteApp, Empresa, Modelo, Nota, Servico, Tomador } from './store.ts';

/** Erro com mensagem pronta para mostrar ao usuário. */
export class ErroApp extends Error {
  readonly status: number;
  constructor(mensagem: string, status = 400) {
    super(mensagem);
    this.name = 'ErroApp';
    this.status = status;
  }
}

export interface Pedido {
  modeloId?: string;
  tomador: Tomador;
  servico: Servico;
  valor: number;
  /** AAAA-MM-DD */
  competencia: string;
}

// ─── Ambientes ───────────────────────────────────────────────────────────────

export const NOMES_AMBIENTE: Record<AmbienteApp, string> = {
  simulado: 'Simulado (offline, não fala com a Receita)',
  homologacao: 'Produção Restrita (teste na Receita, sem valor fiscal)',
  producao: 'Produção (nota REAL)',
};

export function layoutDo(amb: AmbienteApp): LayoutNfse {
  // A Produção Restrita só aceita o leiaute 1.02 (nt009). Em Produção, os dois convivem na transição.
  return amb === 'producao' ? env.layoutProducao : 'nt009';
}

function exigirAmbiente(valor: unknown): AmbienteApp {
  if (valor === 'simulado' || valor === 'homologacao' || valor === 'producao') return valor;
  throw new ErroApp('Ambiente inválido.');
}
export { exigirAmbiente };

// ─── Certificado ─────────────────────────────────────────────────────────────

export interface InfoCertificado {
  configurado: boolean;
  ok: boolean;
  titular?: string;
  cnpj?: string;
  validoAte?: string;
  diasRestantes?: number;
  confereComEmpresa?: boolean;
  erro?: string;
}

const clientes = new Map<AmbienteApp, ClienteNfse>();
let leitura: ClienteNfse | undefined;
let cacheCert: { em: number; info: InfoCertificado } | undefined;
let configVista = '';

/** Se certificado, senha, leiaute ou liberação mudaram, joga fora o que estava em cache. */
function conferirConfig(): void {
  const atual = createHash('sha256').update(JSON.stringify([env.pfxPath, env.pfxSenha, env.layoutProducao, env.permitirProducao])).digest('hex');
  if (atual === configVista) return;
  configVista = atual;
  cacheCert = undefined;
  for (const c of clientes.values()) void c.close().catch(() => undefined);
  clientes.clear();
  void leitura?.close().catch(() => undefined);
  leitura = undefined;
}

function lerPfx(): Buffer {
  if (!env.pfxPath) throw new ErroApp('Certificado não configurado: informe o caminho do .pfx e a senha.');
  if (!existsSync(env.pfxPath)) throw new ErroApp(`Não encontrei o certificado em ${env.pfxPath}. Confira o caminho informado.`);
  return readFileSync(env.pfxPath);
}

export function infoCertificado(): InfoCertificado {
  conferirConfig();
  if (cacheCert && Date.now() - cacheCert.em < 60_000) return cacheCert.info;
  let info: InfoCertificado;
  if (!env.pfxPath) {
    info = { configurado: false, ok: false, erro: 'Certificado não configurado.' };
  } else {
    try {
      const cert = parsePfx(lerPfx(), env.pfxSenha);
      const cnpj = /(\d{14})/.exec(cert.subject.replace(/[.\-/]/g, ''))?.[1];
      const empresa = store.empresa();
      const dias = Math.floor((cert.expiresOn.getTime() - Date.now()) / 86_400_000);
      info = {
        configurado: true,
        ok: dias >= 0,
        titular: cert.subject,
        cnpj,
        validoAte: cert.expiresOn.toISOString(),
        diasRestantes: dias,
        // A Receita aceita certificado de CNPJ com a mesma raiz (8 primeiros dígitos) do emitente.
        confereComEmpresa: empresa && cnpj ? empresa.cnpj.slice(0, 8) === cnpj.slice(0, 8) : undefined,
        erro: dias < 0 ? 'Certificado vencido.' : undefined,
      };
    } catch (e) {
      info = { configurado: true, ok: false, erro: mensagemCertificado(e) };
    }
  }
  cacheCert = { em: Date.now(), info };
  return info;
}

function mensagemCertificado(e: unknown): string {
  if (e instanceof ErroApp) return e.message;
  if (e instanceof InvalidCertificatePasswordError) return 'Senha do certificado incorreta.';
  if (e instanceof ExpiredCertificateError) return 'Certificado vencido.';
  if (e instanceof CertificateError) return `Certificado inválido: ${e.message}`;
  return `Não consegui abrir o certificado: ${e instanceof Error ? e.message : String(e)}`;
}

// ─── Clientes (um por ambiente) ──────────────────────────────────────────────

/** Só os métodos que o app usa; o cliente real e o simulado têm a mesma forma. */
interface ClienteNfse {
  emitir(params: Record<string, unknown>): Promise<any>;
  existsDpsStatus(idDps: string): Promise<boolean>;
  fetchDpsStatus(idDps: string): Promise<{ chaveAcesso: string }>;
  fetchByChave(chave: string): Promise<{ chaveAcesso: string; xmlNfse: string; nfse: NFSe }>;
  fetchByNsu(params: { ultimoNsu: number; cnpjConsulta?: string }): Promise<any>;
  cancelar(params: Record<string, unknown>): Promise<any>;
  replayPendingEvents(): Promise<any[]>;
  close(): Promise<void>;
}


function cliente(amb: AmbienteApp): ClienteNfse {
  conferirConfig();
  const existente = clientes.get(amb);
  if (existente) return existente;
  if (amb === 'producao' && !env.permitirProducao) {
    throw new ErroApp('Produção não está liberada nos ajustes.', 403);
  }
  const layout = layoutDo(amb);
  let novo: ClienteNfse;
  if (amb === 'simulado') {
    novo = new NfseClientFake({ layout, ambiente: TipoAmbiente.Homologacao }) as unknown as ClienteNfse;
  } else {
    const info = infoCertificado();
    if (!info.ok) throw new ErroApp(info.erro ?? 'Certificado indisponível.');
    novo = new NfseClient({
      layout,
      ambiente: amb === 'producao' ? Ambiente.Producao : Ambiente.ProducaoRestrita,
      certificado: { pfx: lerPfx(), password: env.pfxSenha },
      retryStore: retryStoreEmArquivo(amb),
      timeoutMs: 60_000,
    }) as unknown as ClienteNfse;
  }
  clientes.set(amb, novo);
  return novo;
}


/**
 * Cliente de Produção só para LEITURA (histórico). Não depende de a emissão em Produção estar liberada,
 * e nunca é usado para emitir, cancelar ou qualquer outra escrita.
 */
export function clienteLeituraProducao(): Pick<ClienteNfse, 'fetchByNsu'> {
  conferirConfig();
  if (leitura) return leitura;
  const info = infoCertificado();
  if (!info.ok) throw new ErroApp(`Para ler o histórico na Receita é preciso o certificado. ${info.erro ?? ''}`.trim());
  leitura = new NfseClient({
    layout: env.layoutProducao,
    ambiente: Ambiente.Producao,
    certificado: { pfx: lerPfx(), password: env.pfxSenha },
    timeoutMs: 60_000,
  }) as unknown as ClienteNfse;
  return leitura;
}

/** Fecha o cliente de leitura para a próxima chamada abrir uma conexão nova. */
export async function reconectarLeitura(): Promise<void> {
  await leitura?.close().catch(() => undefined);
  leitura = undefined;
}

export async function encerrar(): Promise<void> {
  for (const c of clientes.values()) await c.close().catch(() => undefined);
  clientes.clear();
  await leitura?.close().catch(() => undefined);
  leitura = undefined;
}

/** Guarda em data/pendentes.json os envios que falharam por erro transitório (rede, 5xx, timeout). */
function retryStoreEmArquivo(amb: AmbienteApp): RetryStore {
  type Registro = PendingEvent & { _ambiente: AmbienteApp };
  const todos = (): Registro[] => store.pendentes() as Registro[];
  const reviver = (r: Registro): PendingEvent => {
    const { _ambiente: _, ...p } = r;
    return {
      ...p,
      firstAttemptAt: new Date(p.firstAttemptAt),
      lastAttemptAt: new Date(p.lastAttemptAt),
      ...(p.notBefore ? { notBefore: new Date(p.notBefore) } : {}),
    } as PendingEvent;
  };
  return {
    async save(entrada) {
      const lista = todos().filter((p) => !(p.id === entrada.id && p._ambiente === amb));
      lista.push({ ...entrada, _ambiente: amb } as Registro);
      store.salvarPendentes(lista);
    },
    async list() {
      return todos().filter((p) => p._ambiente === amb).map(reviver);
    },
    async delete(id) {
      store.salvarPendentes(todos().filter((p) => !(p.id === id && p._ambiente === amb)));
    },
  };
}

// ─── Validação e montagem ────────────────────────────────────────────────────

const so = (s: unknown): string => String(s ?? '').replace(/\D/g, '');
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** Data de hoje em Brasília, AAAA-MM-DD. */
export function hojeBrasilia(): string {
  return new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);
}

export function resolverDescricao(descricao: string, competencia: string): string {
  const [ano, mes] = competencia.split('-');
  return descricao
    .replaceAll('{competencia}', `${mes}/${ano}`)
    .replaceAll('{mes}', MESES[Number(mes) - 1] ?? '')
    .replaceAll('{ano}', ano ?? '');
}

export function validarEmpresa(e: Empresa | null): string[] {
  if (!e) return ['Cadastre os dados da empresa.'];
  const p: string[] = [];
  if (so(e.cnpj).length !== 14) p.push('CNPJ da empresa deve ter 14 dígitos.');
  if (!/^\d{7}$/.test(e.codMunicipio)) p.push('Código IBGE do município deve ter 7 dígitos.');
  const serie = Number(e.serie);
  if (!Number.isInteger(serie) || serie < 1 || serie > 49_999) p.push('Série deve ficar entre 1 e 49999 (faixa de aplicativo próprio).');
  if (e.regime.opSimpNac !== '2' && e.regime.opSimpNac !== '3') p.push('Este app só emite para MEI (2) ou ME/EPP do Simples (3).');
  if (e.regime.opSimpNac === '3') {
    if (!e.regime.regApTribSN) p.push('Informe o regime de apuração do Simples (regApTribSN).');
    if (e.pTotTribSN === null || e.pTotTribSN === undefined || !(e.pTotTribSN > 0 && e.pTotTribSN < 100)) {
      p.push('Informe o % aproximado de tributos do Simples (o mesmo que você usa nas notas do portal).');
    }
  }
  return p;
}

function exigirEmpresa(): Empresa {
  const e = store.empresa();
  const problemas = validarEmpresa(e);
  if (!e || problemas.length) throw new ErroApp(`Complete os dados da empresa antes de emitir: ${problemas.join(' ')}`);
  return e;
}

export function normalizarPedido(bruto: unknown): Pedido {
  const b = (bruto ?? {}) as Record<string, any>;
  const t = b.tomador ?? {};
  const s = b.servico ?? {};
  const documento = so(t.documento);
  const tipo: 'CNPJ' | 'CPF' = documento.length === 11 ? 'CPF' : 'CNPJ';
  const erros: string[] = [];
  if (documento.length !== 11 && documento.length !== 14) erros.push('Documento do tomador deve ser CPF (11) ou CNPJ (14 dígitos).');
  const nome = String(t.nome ?? '').trim();
  if (!nome) erros.push('Informe o nome do tomador.');
  const cTribNac = so(s.cTribNac);
  if (cTribNac.length !== 6) erros.push('Código de Tributação Nacional deve ter 6 dígitos (ex.: 010101).');
  const cNBS = so(s.cNBS);
  if (cNBS && cNBS.length !== 9) erros.push('NBS deve ter 9 dígitos.');
  const descricao = String(s.descricao ?? '').trim();
  if (!descricao) erros.push('Informe a descrição do serviço.');
  if (descricao.length > 2000) erros.push('Descrição acima de 2000 caracteres.');
  const valor = Math.round(Number(b.valor) * 100) / 100;
  if (!Number.isFinite(valor) || valor <= 0) erros.push('Valor do serviço deve ser maior que zero.');
  const competencia = String(b.competencia ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(competencia) || Number.isNaN(Date.parse(competencia))) {
    erros.push('Competência inválida (use AAAA-MM-DD).');
  } else if (competencia > hojeBrasilia()) {
    erros.push('A competência não pode ser posterior a hoje.');
  }
  let endereco: Tomador['endereco'] = null;
  if (t.endereco && Object.values(t.endereco).some((v) => String(v ?? '').trim())) {
    const e = t.endereco;
    endereco = {
      codMunicipio: so(e.codMunicipio),
      cep: so(e.cep),
      logradouro: String(e.logradouro ?? '').trim(),
      numero: String(e.numero ?? '').trim(),
      bairro: String(e.bairro ?? '').trim(),
      ...(String(e.complemento ?? '').trim() ? { complemento: String(e.complemento).trim() } : {}),
    };
    if (endereco.codMunicipio.length !== 7 || endereco.cep.length !== 8 || !endereco.logradouro || !endereco.numero || !endereco.bairro) {
      erros.push('Endereço do tomador incompleto: preencha IBGE (7), CEP (8), logradouro, número e bairro, ou deixe tudo em branco.');
    }
  }
  if (erros.length) throw new ErroApp(erros.join(' '));
  const email = String(t.email ?? '').trim();
  return {
    ...(b.modeloId ? { modeloId: String(b.modeloId) } : {}),
    tomador: { tipo, documento, nome, ...(email ? { email } : {}), endereco },
    servico: { cTribNac, ...(cNBS ? { cNBS } : {}), descricao },
    valor,
    competencia,
  };
}

/** Parâmetros no formato da biblioteca. Meio-dia de Brasília evita a data "voltar um dia" por fuso. */
function montarParams(empresa: Empresa, pedido: Pedido): Record<string, unknown> {
  const mei = empresa.regime.opSimpNac === '2';
  return {
    emitente: {
      cnpj: so(empresa.cnpj),
      codMunicipio: empresa.codMunicipio,
      regime: {
        opSimpNac: empresa.regime.opSimpNac,
        ...(mei ? {} : { regApTribSN: empresa.regime.regApTribSN }),
        regEspTrib: empresa.regime.regEspTrib,
      },
      ...(empresa.email ? { email: empresa.email } : {}),
    },
    serie: String(Number(empresa.serie)),
    servico: {
      cTribNac: pedido.servico.cTribNac,
      ...(pedido.servico.cNBS ? { cNBS: pedido.servico.cNBS } : {}),
      descricao: resolverDescricao(pedido.servico.descricao, pedido.competencia),
    },
    valores: { vServ: pedido.valor, ...(mei ? {} : { pTotTribSN: empresa.pTotTribSN }) },
    tomador: {
      documento: pedido.tomador.tipo === 'CPF' ? { CPF: pedido.tomador.documento } : { CNPJ: pedido.tomador.documento },
      nome: pedido.tomador.nome,
      ...(pedido.tomador.email ? { email: pedido.tomador.email } : {}),
      ...(pedido.tomador.endereco ? { endereco: pedido.tomador.endereco } : {}),
    },
    dCompet: new Date(`${pedido.competencia}T12:00:00-03:00`),
    verAplic: 'nfse-local/0.1',
    // Não consultamos o ViaCEP: nenhum dado sai desta máquina a não ser para a Receita.
    skipCepValidation: true,
  };
}

const chaveContador = (amb: AmbienteApp, e: Empresa): string => `${amb}|${so(e.cnpj)}|${Number(e.serie)}`;

const idDaDps = (e: Empresa, nDPS: string): string =>
  buildDpsId({ cLocEmi: e.codMunicipio, tipoInsc: 'CNPJ', inscricaoFederal: so(e.cnpj), serie: String(Number(e.serie)), nDPS });

/** Reserva o próximo nDPS, pulando números que já viraram nota na Receita (HEAD /dps/{id}). */
async function reservarNumero(amb: AmbienteApp, e: Empresa, c: ClienteNfse): Promise<string> {
  const contadores = store.contadores();
  const chave = chaveContador(amb, e);
  let n = (contadores[chave] ?? 0) + 1;
  for (let i = 0; i < 300; i++, n++) {
    if (!(await c.existsDpsStatus(idDaDps(e, String(n))))) {
      contadores[chave] = n;
      store.salvarContadores(contadores);
      return String(n);
    }
  }
  throw new ErroApp('Não achei número de DPS livre nesta série depois de 300 tentativas. Troque a série em Empresa.');
}

export function mensagemErro(e: unknown): string {
  if (e instanceof ErroApp) return e.message;
  if (e instanceof ReceitaRejectionError) {
    const todas = e.mensagens.map((m: any) => `[${m.codigo ?? '?'}] ${m.descricao ?? ''}${m.complemento ? ` — ${m.complemento}` : ''}`);
    return todas.length ? todas.join(' | ') : `[${e.codigo}] ${e.descricao}`;
  }
  if (e instanceof XsdValidationError) return `XML fora do esquema oficial: ${e.violations.map((v) => v.message).join('; ')}`;
  if (e instanceof CertificateError) return mensagemCertificado(e);
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

function identar(xml: string): string {
  let nivel = 0;
  return xml
    .replace(/>\s*</g, '>\n<')
    .split('\n')
    .map((linha) => {
      if (/^<\//.test(linha)) nivel = Math.max(0, nivel - 1);
      const saida = '  '.repeat(nivel) + linha;
      if (/^<[^!?/][^>]*[^/]>$/.test(linha) && !/<\/[^>]+>$/.test(linha)) nivel++;
      return saida;
    })
    .join('\n');
}

// ─── Prévia ──────────────────────────────────────────────────────────────────

interface PreviaGuardada {
  ambiente: AmbienteApp;
  pedido: Pedido;
  duplicada: boolean;
  expiraEm: number;
}
const previas = new Map<string, PreviaGuardada>();
const VALIDADE_PREVIA_MS = 15 * 60_000;

/** Nota do mesmo modelo (ou, em Produção, do mesmo tomador no histórico da Receita) já existente no mês. */
function jaEmitidaNoMes(amb: AmbienteApp, pedido: Pedido): { status: string; numeroNfse?: string; origem: 'app' | 'receita' } | undefined {
  const mes = pedido.competencia.slice(0, 7);
  const local = store
    .notas()
    .find(
      (n) =>
        n.ambiente === amb &&
        ((pedido.modeloId && n.modeloId === pedido.modeloId) || n.tomadorDocumento === pedido.tomador.documento) &&
        n.competencia.slice(0, 7) === mes &&
        (n.status === 'autorizada' || n.status === 'pendente'),
    );
  if (local) return { status: local.status, ...(local.numeroNfse ? { numeroNfse: local.numeroNfse } : {}), origem: 'app' };
  if (amb === 'producao') {
    const naReceita = store
      .historico()
      .notas.find((n) => !n.cancelada && n.tomador?.documento === pedido.tomador.documento && n.competencia.slice(0, 7) === mes);
    if (naReceita) return { status: 'autorizada', numeroNfse: naReceita.numero, origem: 'receita' };
  }
  return undefined;
}

export async function previa(ambBruto: unknown, pedidoBruto: unknown) {
  const amb = exigirAmbiente(ambBruto);
  if (amb === 'producao' && !env.permitirProducao) cliente(amb); // lança o erro explicativo
  const empresa = exigirEmpresa();
  const pedido = normalizarPedido(pedidoBruto);
  const layout = layoutDo(amb);
  const numeroPrevisto = String((store.contadores()[chaveContador(amb, empresa)] ?? 0) + 1);
  const params = montarParams(empresa, pedido);

  let xml: string;
  try {
    const dps = buildDps({ ...params, layout, nDPS: numeroPrevisto, tpAmb: amb === 'producao' ? '1' : '2' } as never);
    xml = buildDpsXml(dps);
    const validacao = await validateDpsXml(xml, { layout, throwOnInvalid: false });
    if (!validacao.valid) {
      throw new ErroApp(`A DPS não passou no esquema oficial (${layout}): ${validacao.violations.map((v) => v.message).join('; ')}`);
    }
  } catch (e) {
    throw e instanceof ErroApp ? e : new ErroApp(`Dados recusados antes do envio: ${mensagemErro(e)}`);
  }

  const avisos: string[] = [];
  if (amb !== 'simulado') {
    // Exercita certificado + assinatura sem enviar nada.
    try {
      await cliente(amb).emitir({ ...params, nDPS: numeroPrevisto, dryRun: true });
    } catch (e) {
      throw new ErroApp(`Falha ao assinar a DPS com o certificado: ${mensagemErro(e)}`);
    }
    const cert = infoCertificado();
    if (cert.confereComEmpresa === false) avisos.push(`O certificado é do CNPJ ${cert.cnpj}, de raiz diferente da empresa cadastrada. A Receita deve rejeitar.`);
    if ((cert.diasRestantes ?? 99) <= 15) avisos.push(`O certificado vence em ${cert.diasRestantes} dia(s).`);
  }
  const anterior = jaEmitidaNoMes(amb, pedido);
  if (anterior) {
    avisos.push(`Já existe nota ${anterior.origem === 'receita' ? 'para este tomador, no histórico da Receita,' : 'para este tomador'} em ${pedido.competencia.slice(5, 7)}/${pedido.competencia.slice(0, 4)} (${anterior.status}${anterior.numeroNfse ? `, nº ${anterior.numeroNfse}` : ''}).`);
  }
  if (!pedido.tomador.endereco) avisos.push('Tomador sem endereço. O esquema aceita; confirme na Produção Restrita se a Receita também aceita para este tomador.');

  for (const [id, p] of previas) if (p.expiraEm < Date.now()) previas.delete(id);
  const previaId = randomUUID();
  previas.set(previaId, { ambiente: amb, pedido, duplicada: Boolean(anterior), expiraEm: Date.now() + VALIDADE_PREVIA_MS });

  return {
    previaId,
    // Impressão digital do que foi mostrado. Quem emite em outro processo devolve este valor para provar que emite o mesmo pedido.
    confere: createHash('sha256').update(JSON.stringify([amb, layout, pedido, empresa])).digest('hex'),
    ambiente: amb,
    ambienteNome: NOMES_AMBIENTE[amb],
    layout,
    numeroPrevisto,
    serie: String(Number(empresa.serie)),
    duplicada: Boolean(anterior),
    avisos,
    resumo: {
      prestador: `${empresa.razaoSocial} (${empresa.cnpj})`,
      tomador: `${pedido.tomador.nome} (${pedido.tomador.tipo} ${pedido.tomador.documento})`,
      servico: `${pedido.servico.cTribNac}${pedido.servico.cNBS ? ` · NBS ${pedido.servico.cNBS}` : ''}`,
      descricao: resolverDescricao(pedido.servico.descricao, pedido.competencia),
      valor: pedido.valor,
      competencia: pedido.competencia,
      pTotTribSN: empresa.regime.opSimpNac === '3' ? empresa.pTotTribSN : null,
    },
    xml: identar(xml),
  };
}

// ─── Emissão ─────────────────────────────────────────────────────────────────

function atualizarNota(nota: Nota): void {
  const notas = store.notas();
  const i = notas.findIndex((n) => n.id === nota.id);
  if (i >= 0) notas[i] = nota;
  else notas.unshift(nota);
  store.salvarNotas(notas);
}

async function registrarAutorizada(nota: Nota, r: { chaveAcesso: string; xmlNfse?: string; nfse?: NFSe }): Promise<void> {
  nota.status = 'autorizada';
  nota.chaveAcesso = r.chaveAcesso;
  delete nota.mensagem;
  const numero = (r.nfse as any)?.infNFSe?.nNFSe;
  if (numero !== undefined) nota.numeroNfse = String(numero);
  if (r.xmlNfse) writeFileSync(store.caminhoArquivoNota(`${r.chaveAcesso}.xml`), r.xmlNfse, 'utf8');
  // Nota simulada não ganha DANFSe: evita um PDF com cara de nota fiscal sem ser.
  if (r.nfse && nota.ambiente !== 'simulado') {
    try {
      writeFileSync(store.caminhoArquivoNota(`${r.chaveAcesso}.pdf`), await gerarDanfse(r.nfse));
    } catch {
      // O PDF é conveniência: a nota vale pelo XML. Dá para gerar de novo depois.
    }
  }
  atualizarNota(nota);
}

export function emitir(previaId: unknown, opcoes: { permitirDuplicada?: boolean } = {}): Promise<Nota> {
  return emSerie(async () => {
    const p = previas.get(String(previaId));
    if (!p || p.expiraEm < Date.now()) throw new ErroApp('Prévia expirada ou inexistente. Gere a prévia de novo.', 409);
    if (p.duplicada && !opcoes.permitirDuplicada) {
      throw new ErroApp('Já existe nota deste modelo nesta competência. Confirme a emissão duplicada para continuar.', 409);
    }
    // A prévia vale para um único envio: evita nota dobrada por duplo clique.
    previas.delete(String(previaId));

    const { ambiente: amb, pedido } = p;
    const empresa = exigirEmpresa();
    const c = cliente(amb);
    const nDPS = await reservarNumero(amb, empresa, c).catch((e) => {
      throw new ErroApp(`Não consegui conferir a numeração na Receita, nada foi enviado: ${mensagemErro(e)}`, 502);
    });

    const nota: Nota = {
      id: randomUUID(),
      ambiente: amb,
      layout: layoutDo(amb),
      ...(pedido.modeloId ? { modeloId: pedido.modeloId } : {}),
      serie: String(Number(empresa.serie)),
      nDPS,
      idDps: idDaDps(empresa, nDPS),
      tomadorNome: pedido.tomador.nome,
      tomadorDocumento: pedido.tomador.documento,
      descricao: resolverDescricao(pedido.servico.descricao, pedido.competencia),
      valor: pedido.valor,
      competencia: pedido.competencia,
      criadaEm: new Date().toISOString(),
      status: 'pendente',
      mensagem: 'Envio em andamento.',
    };
    atualizarNota(nota);

    try {
      // dhEmi 1 minuto atrás: a Receita rejeita data/hora à frente do relógio dela.
      const r = await c.emitir({ ...montarParams(empresa, pedido), nDPS, dhEmi: new Date(Date.now() - 60_000) });
      if (r.status === 'ok') {
        await registrarAutorizada(nota, r.nfse);
      } else {
        nota.status = 'pendente';
        nota.mensagem = `Erro transitório, guardado para reenvio: ${mensagemErro(r.error)}`;
        atualizarNota(nota);
      }
    } catch (e) {
      if (e instanceof UnreadableAuthorizedNfseError) {
        // A nota FOI autorizada; só a resposta veio ilegível. Nunca reemitir.
        await registrarAutorizada(nota, { chaveAcesso: e.chaveAcesso, xmlNfse: e.xmlNfse });
        nota.mensagem = 'Autorizada, mas a resposta veio ilegível. Confira no portal.';
        atualizarNota(nota);
      } else {
        nota.status = 'rejeitada';
        nota.mensagem = mensagemErro(e);
        atualizarNota(nota);
      }
    }
    return nota;
  });
}

// ─── Depois da emissão ───────────────────────────────────────────────────────

function acharNota(id: string): Nota {
  const nota = store.notas().find((n) => n.id === id);
  if (!nota) throw new ErroApp('Nota não encontrada.', 404);
  return nota;
}

/** Confere na Receita o estado de uma nota pendente/rejeitada (pela DPS) ou rebaixa o XML (pela chave). */
export function conferir(id: string): Promise<Nota> {
  return emSerie(async () => {
    const nota = acharNota(id);
    if (nota.ambiente === 'simulado') throw new ErroApp('Nota simulada: não há o que conferir na Receita.');
    const c = cliente(nota.ambiente);
    try {
      let chave = nota.chaveAcesso;
      if (!chave && nota.idDps) {
        if (!(await c.existsDpsStatus(nota.idDps))) {
          throw new ErroApp('A Receita não tem nota para esta DPS: ela não foi autorizada.', 404);
        }
        chave = (await c.fetchDpsStatus(nota.idDps)).chaveAcesso;
      }
      if (!chave) throw new ErroApp('Esta nota não tem chave nem DPS para consultar.');
      const r = await c.fetchByChave(chave);
      const cancelada = nota.status === 'cancelada';
      await registrarAutorizada(nota, r);
      if (cancelada) {
        nota.status = 'cancelada';
        atualizarNota(nota);
      }
      return nota;
    } catch (e) {
      throw e instanceof ErroApp ? e : new ErroApp(`Consulta falhou: ${mensagemErro(e)}`, 502);
    }
  });
}

export function cancelar(id: string, cMotivoBruto: unknown, xMotivoBruto: unknown): Promise<Nota> {
  return emSerie(async () => {
    const nota = acharNota(id);
    if (nota.status !== 'autorizada' || !nota.chaveAcesso) throw new ErroApp('Só dá para cancelar nota autorizada.');
    const cMotivo = String(cMotivoBruto);
    if (!['1', '2', '9'].includes(cMotivo)) throw new ErroApp('Motivo inválido (1 = erro na emissão, 2 = serviço não prestado, 9 = outros).');
    const xMotivo = String(xMotivoBruto ?? '').trim();
    if (xMotivo.length < 15 || xMotivo.length > 255) throw new ErroApp('A justificativa precisa ter de 15 a 255 caracteres.');
    const empresa = exigirEmpresa();
    if (nota.ambiente === 'simulado') {
      // O simulador não guarda estado entre execuções: o cancelamento simulado é só local.
      nota.status = 'cancelada';
      nota.canceladaEm = new Date().toISOString();
      atualizarNota(nota);
      return nota;
    }
    try {
      const r = await cliente(nota.ambiente).cancelar({ chaveAcesso: nota.chaveAcesso, autor: { CNPJ: so(empresa.cnpj) }, cMotivo, xMotivo });
      if (r.status === 'ok') {
        nota.status = 'cancelada';
        nota.canceladaEm = new Date().toISOString();
        if (r.evento?.xmlEvento) writeFileSync(store.caminhoArquivoNota(`${nota.chaveAcesso}-cancelamento.xml`), r.evento.xmlEvento, 'utf8');
        rmSync(store.caminhoArquivoNota(`${nota.chaveAcesso}.pdf`), { force: true });
      } else {
        nota.mensagem = `Cancelamento guardado para reenvio: ${mensagemErro(r.error)}`;
      }
      atualizarNota(nota);
      return nota;
    } catch (e) {
      throw new ErroApp(`Cancelamento recusado: ${mensagemErro(e)}`, 502);
    }
  });
}

/** Cancela pela chave: serve para nota emitida aqui ou por outro canal (portal), desde que esteja no histórico. */
export async function cancelarPorChave(chave: string, cMotivo: unknown, xMotivo: unknown): Promise<{ chave: string; status: string; mensagem?: string }> {
  const doApp = store.notas().find((n) => n.chaveAcesso === chave && n.status === 'autorizada');
  if (doApp) {
    const n = await cancelar(doApp.id, cMotivo, xMotivo);
    marcarCanceladaNoHistorico(chave, n.status === 'cancelada');
    return { chave, status: n.status, ...(n.mensagem ? { mensagem: n.mensagem } : {}) };
  }
  return emSerie(async () => {
    const h = store.historico();
    const nota = h.notas.find((n) => n.chave === chave);
    if (!nota) throw new ErroApp('Não achei esta nota no histórico lido da Receita. Leia a Receita de novo e confira a chave.', 404);
    if (nota.cancelada) throw new ErroApp('Esta nota já está cancelada.');
    const motivo = String(cMotivo);
    if (!['1', '2', '9'].includes(motivo)) throw new ErroApp('Motivo inválido (1 = erro na emissão, 2 = serviço não prestado, 9 = outros).');
    const texto = String(xMotivo ?? '').trim();
    if (texto.length < 15 || texto.length > 255) throw new ErroApp('A justificativa precisa ter de 15 a 255 caracteres.');
    const empresa = exigirEmpresa();
    try {
      const r = await cliente('producao').cancelar({ chaveAcesso: chave, autor: { CNPJ: so(empresa.cnpj) }, cMotivo: motivo, xMotivo: texto });
      if (r.status !== 'ok') return { chave, status: 'pendente', mensagem: `Cancelamento guardado para reenvio: ${mensagemErro(r.error)}` };
      if (r.evento?.xmlEvento) writeFileSync(store.caminhoArquivoNota(`${chave}-cancelamento.xml`), r.evento.xmlEvento, 'utf8');
      rmSync(store.caminhoArquivoNota(`${chave}.pdf`), { force: true });
    } catch (e) {
      throw e instanceof ErroApp ? e : new ErroApp(`Cancelamento recusado: ${mensagemErro(e)}`, 502);
    }
    marcarCanceladaNoHistorico(chave, true);
    return { chave, status: 'cancelada' };
  });
}

function marcarCanceladaNoHistorico(chave: string, cancelada: boolean): void {
  if (!cancelada) return;
  const h = store.historico();
  const nota = h.notas.find((n) => n.chave === chave);
  if (nota) nota.cancelada = true;
  if (!h.chavesCanceladas.includes(chave)) h.chavesCanceladas.push(chave);
  store.salvarHistorico(h);
}

/** Reenvia o que ficou pendente por erro transitório. */
export function reenviarPendentes(ambBruto: unknown): Promise<{ resolvidas: number; aindaPendentes: number; falhas: number }> {
  return emSerie(async () => {
    const amb = exigirAmbiente(ambBruto);
    const itens = await cliente(amb).replayPendingEvents();
    const saida = { resolvidas: 0, aindaPendentes: 0, falhas: 0 };
    const notas = (): Nota[] => store.notas().filter((n) => n.ambiente === amb);
    for (const item of itens) {
      if (item.status === 'success_emission') {
        const nota = notas().find((n) => n.idDps === item.emission.idDps);
        if (nota) await registrarAutorizada(nota, item.emission);
        saida.resolvidas++;
      } else if (item.status === 'success_emission_unreadable') {
        const nota = notas().find((n) => n.status === 'pendente' && item.id.includes(n.idDps ?? '\u0000'));
        if (nota) await registrarAutorizada(nota, { chaveAcesso: item.error.chaveAcesso, xmlNfse: item.error.xmlNfse });
        saida.resolvidas++;
      } else if (item.status === 'success') {
        const nota = notas().find((n) => n.chaveAcesso && item.id.includes(n.chaveAcesso));
        if (nota) {
          nota.status = 'cancelada';
          nota.canceladaEm = new Date().toISOString();
          delete nota.mensagem;
          atualizarNota(nota);
        }
        saida.resolvidas++;
      } else if (item.status === 'failed_permanent') {
        const nota = notas().find((n) => n.status === 'pendente' && item.id.includes(n.idDps ?? '\u0000'));
        if (nota) {
          nota.status = 'rejeitada';
          nota.mensagem = mensagemErro(item.error);
          atualizarNota(nota);
        }
        saida.falhas++;
      } else {
        saida.aindaPendentes++;
      }
    }
    return saida;
  });
}

export function lerXml(id: string): { nome: string; conteudo: Buffer } {
  const nota = acharNota(id);
  const caminho = nota.chaveAcesso ? store.caminhoArquivoNota(`${nota.chaveAcesso}.xml`) : '';
  if (!caminho || !existsSync(caminho)) throw new ErroApp('XML não disponível para esta nota.', 404);
  return { nome: `NFSe-${nota.numeroNfse ?? nota.chaveAcesso}.xml`, conteudo: readFileSync(caminho) };
}

export async function lerDanfse(id: string): Promise<{ nome: string; conteudo: Buffer }> {
  const nota = acharNota(id);
  if (!nota.chaveAcesso) throw new ErroApp('Esta nota não tem chave de acesso.', 404);
  if (nota.ambiente === 'simulado') throw new ErroApp('Nota simulada não tem DANFSe. Use a Produção Restrita para ver o PDF.', 400);
  const pdf = store.caminhoArquivoNota(`${nota.chaveAcesso}.pdf`);
  if (!existsSync(pdf)) {
    const xml = store.caminhoArquivoNota(`${nota.chaveAcesso}.xml`);
    if (!existsSync(xml)) throw new ErroApp('Sem XML para gerar o DANFSe.', 404);
    try {
      const nfse = parseNfseXml(readFileSync(xml, 'utf8'));
      writeFileSync(pdf, await gerarDanfse(nfse, nota.status === 'cancelada' ? { situacao: 'cancelada' } : {}));
    } catch (e) {
      throw new ErroApp(`Não consegui gerar o DANFSe a partir do XML: ${mensagemErro(e)}. Baixe o PDF pelo portal.`, 500);
    }
  }
  return { nome: `DANFSe-${nota.numeroNfse ?? nota.chaveAcesso}.pdf`, conteudo: readFileSync(pdf) };
}

// ─── Saneamento de cadastros ─────────────────────────────────────────────────

export function sanearEmpresa(b: Record<string, any>): Empresa {
  const regime = b.regime ?? {};
  const p = b.pTotTribSN === null || b.pTotTribSN === '' || b.pTotTribSN === undefined ? null : Number(b.pTotTribSN);
  const empresa: Empresa = {
    cnpj: String(b.cnpj ?? '').replace(/\D/g, ''),
    razaoSocial: String(b.razaoSocial ?? '').trim(),
    codMunicipio: String(b.codMunicipio ?? '').replace(/\D/g, ''),
    ...(String(b.email ?? '').trim() ? { email: String(b.email).trim() } : {}),
    regime: {
      opSimpNac: String(regime.opSimpNac) === '2' ? '2' : '3',
      ...(String(regime.opSimpNac) === '2' ? {} : { regApTribSN: (['1', '2', '3'].includes(String(regime.regApTribSN)) ? String(regime.regApTribSN) : '1') as '1' | '2' | '3' }),
      regEspTrib: String(regime.regEspTrib ?? '0').replace(/\D/g, '') || '0',
    },
    serie: String(Number(b.serie) || 1),
    pTotTribSN: p !== null && Number.isFinite(p) ? p : null,
    rbt12Manual: Number(b.rbt12Manual) > 0 ? Number(b.rbt12Manual) : null,
    metaMensal: Number(b.metaMensal) > 0 ? Number(b.metaMensal) : null,
  };
  if (!empresa.razaoSocial) throw new ErroApp('Informe a razão social.');
  return empresa;
}

export function sanearModelo(b: Record<string, any>): Modelo {
  const nome = String(b.nome ?? '').trim();
  if (!nome) throw new ErroApp('Dê um nome ao modelo.');
  // Reaproveita a validação do pedido (documento, códigos, valor).
  const pedido = normalizarPedido({ ...b, competencia: hojeBrasilia() });
  const id =
    String(b.id ?? '').trim() ||
    nome
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') ||
    `modelo-${Date.now()}`;
  return { id, nome, tomador: pedido.tomador, servico: pedido.servico, valor: pedido.valor, recorrencia: b.recorrencia === 'mensal' ? 'mensal' : null };
}

// ─── Leituras para a tela e o CLI ────────────────────────────────────────────

/** Ajustes sem a senha: a tela nunca recebe a senha de volta. */
export function configVisivel() {
  const c = lerConfigLocal();
  return {
    pfxPath: env.pfxPath,
    temSenha: Boolean(env.pfxSenha),
    permitirProducao: env.permitirProducao,
    layoutProducao: env.layoutProducao,
    // Quando o .env define o valor, a tela não consegue mudá-lo.
    fixadoNoEnv: {
      pfxPath: Boolean((process.env.CERT_PFX_PATH ?? '').trim()),
      pfxSenha: Boolean(process.env.CERT_PASSWORD),
      permitirProducao: Boolean(process.env.NFSE_PERMITIR_PRODUCAO),
    },
    gravadoPeloApp: Object.keys(c).length > 0,
  };
}

export function salvarConfig(b: Record<string, any>): void {
  const atual = lerConfigLocal();
  const pfxPath = String(b.pfxPath ?? atual.pfxPath ?? '').trim().replace(/^"(.*)"$/, '$1');
  if (pfxPath && !existsSync(pfxPath)) throw new ErroApp(`Não encontrei arquivo em ${pfxPath}.`);
  gravarConfigLocal({
    ...(pfxPath ? { pfxPath } : {}),
    // Senha em branco mantém a que já estava gravada.
    ...(typeof b.pfxSenha === 'string' && b.pfxSenha !== '' ? { pfxSenha: b.pfxSenha } : atual.pfxSenha ? { pfxSenha: atual.pfxSenha } : {}),
    permitirProducao: b.permitirProducao === true,
    layoutProducao: b.layoutProducao === 'nt004' ? 'nt004' : 'nt009',
  });
}

/** Caminho no disco do XML ou do DANFSe de uma nota (gera o PDF se faltar). */
export async function caminhoArquivo(id: string, tipo: unknown): Promise<string> {
  const nota = acharNota(id);
  if (!nota.chaveAcesso) throw new ErroApp('Esta nota não tem chave de acesso.', 404);
  if (tipo === 'pdf') {
    await lerDanfse(id);
    return store.caminhoArquivoNota(`${nota.chaveAcesso}.pdf`);
  }
  lerXml(id);
  return store.caminhoArquivoNota(`${nota.chaveAcesso}.xml`);
}

export function estado() {
  const empresa = store.empresa();
  const contadores = store.contadores();
  const cert = infoCertificado();
  const ambientes = (['simulado', 'homologacao', 'producao'] as const).map((id) => {
    let bloqueio: string | undefined;
    if (id !== 'simulado' && !cert.ok) bloqueio = cert.erro;
    if (id === 'producao' && !env.permitirProducao) bloqueio = 'Produção não liberada nos ajustes.';
    return {
      id,
      nome: NOMES_AMBIENTE[id],
      layout: layoutDo(id),
      habilitado: !bloqueio,
      bloqueio,
      proximoNumero: empresa ? (contadores[chaveContador(id, empresa)] ?? 0) + 1 : 1,
    };
  });
  return { empresa, problemasEmpresa: validarEmpresa(empresa), certificado: cert, ambientes, hoje: hojeBrasilia() };
}

/** Modelos mensais que ainda não têm nota (autorizada ou pendente) no mês. */
export function pendencias(ambBruto: unknown, mes: string = hojeBrasilia().slice(0, 7)): Modelo[] {
  const amb = exigirAmbiente(ambBruto);
  const notas = store.notas();
  // Em Produção, nota emitida por outro canal (portal web) também conta: vem do histórico lido da Receita.
  const historico = amb === 'producao' ? store.historico().notas : [];
  return store
    .modelos()
    .filter((m) => m.recorrencia === 'mensal')
    .filter(
      (m) =>
        !notas.some((n) => n.ambiente === amb && (n.modeloId === m.id || n.tomadorDocumento === m.tomador.documento) && n.competencia.slice(0, 7) === mes && (n.status === 'autorizada' || n.status === 'pendente')) &&
        !historico.some((n) => !n.cancelada && n.tomador?.documento === m.tomador.documento && n.competencia.slice(0, 7) === mes),
    );
}

export function pedidoDoModelo(modeloId: string, extras: { valor?: number; competencia?: string } = {}): Pedido {
  const m = store.modelos().find((x) => x.id === modeloId);
  if (!m) throw new ErroApp(`Modelo "${modeloId}" não existe.`, 404);
  return {
    modeloId: m.id,
    tomador: m.tomador,
    servico: m.servico,
    valor: extras.valor ?? m.valor,
    competencia: extras.competencia ?? hojeBrasilia(),
  };
}
