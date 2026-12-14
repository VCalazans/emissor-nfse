/**
 * Servidor MCP local (stdio): deixa o Claude emitir e consultar NFS-e por conversa.
 *
 * Registro no Claude desktop: o botão "Ligar no Claude desktop", nos Ajustes do app, grava em claude_desktop_config.json:
 *   "nfse": { "command": "<node 22.19+>", "args": ["<pasta do motor>/src/mcp.ts"] }
 *
 * Segurança: emitir e cancelar só acontecem com uma prévia anterior e com o usuário confirmando na conversa.
 * Produção só funciona se estiver liberada nos ajustes do app.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { arquivoDaNota, buscarNotas, resolverNota, resolverPedido } from './conversa.ts';
import { aprendizado, sincronizar } from './historico.ts';
import { consultarLote, emitirLote, previaLote } from './lote.ts';
import * as nfse from './nfse.ts';
import { rotina } from './rotina.ts';
import { ErroApp } from './nfse.ts';
import { prepararDados, store } from './store.ts';
import { VERSAO_MOTOR } from './versao.ts';

prepararDados();

const INSTRUCOES = `Emissor de NFS-e (Emissor Nacional) da empresa do usuário, rodando no computador dele com o certificado A1.

Regras de uso:
1. Para emitir: chame nfse_previa, mostre ao usuário tomador, serviço, descrição, competência, valor, ambiente e todos os avisos, e SÓ chame nfse_emitir depois de o usuário confirmar nesta conversa. Um pedido como "emite a nota do cliente Alfa" autoriza a prévia, não o envio.
2. Nota em "producao" é real e vai para a Receita. Nunca emita nem cancele em produção sem confirmação explícita. Use "homologacao" para testes (sem valor fiscal) e "simulado" para demonstrar sem rede.
3. Para "copiar" uma nota já emitida, use copiarDeNota em nfse_previa e informe por cima só o que muda (valor, competência, descrição). Se a descrição copiada citar um mês, pergunte ou ajuste para a nova competência.
4. Não invente dados fiscais (código de serviço, NBS, regime, % de tributos). Use os das notas anteriores do cliente (nfse_clientes, nfse_notas) ou pergunte.
5. Se a prévia avisar que já existe nota para o tomador no mês, mostre o aviso e só siga com permitirDuplicada se o usuário pedir.
6. Se faltar histórico ou ele estiver antigo, ofereça nfse_ler_receita (só consulta).
7. Várias notas de uma vez: use nfse_lote_previa (as mensais do mês, uma lista de notas ou o texto de uma planilha). Mostre ao usuário a tabela com todas as linhas, os avisos, as linhas com erro, a quantidade e o total. SÓ chame nfse_lote_emitir depois de ele confirmar a quantidade e o total nesta conversa, e repasse exatamente esses dois números. Linha duplicada só entra se ele pedir. Se o lote parar no meio, mostre o motivo e não monte outro lote com as mesmas notas: retome o mesmo com nfse_lote_emitir.
8. Nunca peça a senha do certificado na conversa: ela é configurada no app "Emissor NFS-e local".`;

const servidor = new McpServer({ name: 'nfse-local', version: VERSAO_MOTOR }, { instructions: INSTRUCOES });

type Retorno = { content: { type: 'text'; text: string }[]; isError?: boolean };
async function responder(fn: () => unknown | Promise<unknown>): Promise<Retorno> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(await fn(), null, 1) }] };
  } catch (e) {
    const texto = e instanceof ErroApp ? e.message : `Erro interno: ${e instanceof Error ? e.message : String(e)}`;
    return { content: [{ type: 'text', text: texto }], isError: true };
  }
}

const AMBIENTE = z.enum(['producao', 'homologacao', 'simulado']).describe('producao = nota REAL; homologacao = Produção Restrita, teste sem valor fiscal; simulado = offline');
const mesAtual = (): string => nfse.hojeBrasilia().slice(0, 7);

servidor.registerTool(
  'nfse_status',
  {
    title: 'Situação do emissor',
    description: 'Empresa, certificado, ambientes liberados, modelos salvos, notas mensais que faltam emitir neste mês e resumo do histórico. Comece por aqui quando não souber o estado.',
    annotations: { readOnlyHint: true },
  },
  () =>
    responder(() => {
      const e = nfse.estado();
      const h = aprendizado(store.historico(), store.modelos(), mesAtual());
      return {
        versao: VERSAO_MOTOR,
        hoje: e.hoje,
        empresa: e.empresa,
        pendenciasDeCadastro: e.problemasEmpresa,
        certificado: e.certificado,
        ambientes: e.ambientes,
        modelos: store.modelos().map((m) => ({ id: m.id, nome: m.nome, tomador: m.tomador.nome, valor: m.valor, recorrencia: m.recorrencia })),
        mensaisQueFaltamEmProducao: nfse.pendencias('producao').map((m) => ({ modeloId: m.id, nome: m.nome, tomador: m.tomador.nome, valor: m.valor })),
        historico: { lidoEm: h.sincronizadoEm, notas: h.total, canceladas: h.canceladas, clientes: h.clientes.length, regimeObservado: h.regimeObservado },
      };
    }),
);

servidor.registerTool(
  'nfse_rotina',
  {
    title: 'Rotina contábil do mês',
    description: 'Faturado no mês, RBT12, alíquota efetiva (Anexo III), DAS e pró-labore mínimo estimados, últimos meses, projeção na meta e próximos prazos. São estimativas calculadas das notas lidas; o valor oficial do DAS é o do PGDAS-D.',
    annotations: { readOnlyHint: true },
  },
  () =>
    responder(() => {
      const e = nfse.estado();
      return rotina(store.historico(), e.empresa, e.hoje, e.certificado.validoAte);
    }),
);

servidor.registerTool(
  'nfse_ler_receita',
  {
    title: 'Ler notas já emitidas na Receita',
    description: 'Busca na Receita (ADN) as NFS-e que a empresa emitiu por qualquer canal desde a última leitura e atualiza o histórico local. Só consulta; exige o certificado. O servidor da Receita costuma demorar para aceitar a conexão, então a leitura tenta de novo sozinha e pode levar alguns minutos. Quando a leitura está em dia, a Receita pede uma hora de espera antes da próxima consulta.',
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  () => responder(() => sincronizar()),
);

servidor.registerTool(
  'nfse_clientes',
  {
    title: 'Clientes conhecidos',
    description: 'Clientes aprendidos das notas já emitidas: recorrência, última competência, valor habitual, serviço, descrição da última nota, endereço e se falta a nota deste mês.',
    inputSchema: { busca: z.string().optional().describe('Parte do nome ou do CNPJ/CPF') },
    annotations: { readOnlyHint: true },
  },
  ({ busca }) =>
    responder(() => {
      const h = aprendizado(store.historico(), store.modelos(), mesAtual());
      const t = (busca ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
      const d = (busca ?? '').replace(/\D/g, '');
      const clientes = h.clientes.filter((c) => !t || c.nome.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().includes(t) || (d !== '' && c.documento.includes(d)));
      return { historicoLidoEm: h.sincronizadoEm, clientes };
    }),
);

servidor.registerTool(
  'nfse_notas',
  {
    title: 'Procurar notas emitidas',
    description: 'Procura no histórico lido da Receita, da mais recente para a mais antiga. Devolve número, chave, competência, valor, tomador e serviço de cada nota, prontos para copiar.',
    inputSchema: {
      busca: z.string().optional().describe('Nome ou documento do tomador, trecho da descrição ou número da nota'),
      de: z.string().regex(/^\d{4}-\d{2}/).optional().describe('Competência inicial, AAAA-MM'),
      ate: z.string().regex(/^\d{4}-\d{2}/).optional().describe('Competência final, AAAA-MM'),
      limite: z.number().int().min(1).max(100).optional(),
      incluirCanceladas: z.boolean().optional(),
    },
    annotations: { readOnlyHint: true },
  },
  (f) => responder(() => buscarNotas(f)),
);

const TOMADOR = z
  .object({
    documento: z.string().describe('CNPJ ou CPF'),
    nome: z.string(),
    email: z.string().optional(),
    endereco: z.object({ codMunicipio: z.string(), cep: z.string(), logradouro: z.string(), numero: z.string(), bairro: z.string(), complemento: z.string().optional() }).optional(),
  })
  .partial();
const SERVICO = z.object({ cTribNac: z.string().describe('Código de Tributação Nacional, 6 dígitos'), cNBS: z.string(), descricao: z.string() }).partial();
const BASE_PEDIDO = {
  copiarDeNota: z.string().optional().describe('Número ou chave de uma NFS-e já emitida: copia tomador, serviço, descrição e valor'),
  clienteDocumento: z.string().optional().describe('CNPJ/CPF de um cliente conhecido: usa a última nota dele como base'),
  modeloId: z.string().optional().describe('Id de um modelo salvo (veja nfse_status)'),
  tomador: TOMADOR.optional().describe('Substitui campos do tomador da base, ou define o tomador de uma nota nova'),
  servico: SERVICO.optional().describe('Substitui campos do serviço da base'),
  descricao: z.string().optional().describe('Descrição do serviço para esta nota'),
  valor: z.number().positive().optional().describe('Valor do serviço em reais'),
};

servidor.registerTool(
  'nfse_previa',
  {
    title: 'Montar a prévia de uma nota',
    description:
      'Monta e valida a nota SEM enviar. Base opcional: copiarDeNota, clienteDocumento ou modeloId; o que for informado por cima substitui a base. Devolve o resumo, os avisos e o previaId que nfse_emitir exige. Mostre o resultado ao usuário antes de emitir.',
    inputSchema: { ambiente: AMBIENTE, ...BASE_PEDIDO, competencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('AAAA-MM-DD; padrão: hoje') },
    annotations: { readOnlyHint: true },
  },
  ({ ambiente, ...entrada }) =>
    responder(async () => {
      const { pedido, origem } = resolverPedido(entrada);
      const p = await nfse.previa(ambiente, pedido);
      return {
        previaId: p.previaId,
        validaPor: '15 minutos, para um único envio',
        ambiente: p.ambienteNome,
        notaReal: p.ambiente === 'producao',
        base: origem,
        resumo: p.resumo,
        dps: { serie: p.serie, numeroPrevisto: p.numeroPrevisto, leiaute: p.layout },
        jaExisteNotaNoMes: p.duplicada,
        avisos: p.avisos,
      };
    }),
);

servidor.registerTool(
  'nfse_emitir',
  {
    title: 'Emitir a nota de uma prévia',
    description:
      'ENVIA à Receita a nota de uma prévia feita por nfse_previa. Em produção a nota é real. Chame somente depois de o usuário ver a prévia e confirmar nesta conversa. Cada previaId serve para um envio.',
    inputSchema: {
      previaId: z.string().describe('O previaId devolvido por nfse_previa'),
      permitirDuplicada: z.boolean().optional().describe('true só se o usuário confirmou emitir outra nota para o mesmo tomador/modelo no mês'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  ({ previaId, permitirDuplicada }) =>
    responder(async () => {
      const n = await nfse.emitir(previaId, { permitirDuplicada: permitirDuplicada === true });
      return {
        resultado: n.status,
        ambiente: nfse.NOMES_AMBIENTE[n.ambiente],
        numeroNfse: n.numeroNfse ?? null,
        chaveAcesso: n.chaveAcesso ?? null,
        tomador: n.tomadorNome,
        valor: n.valor,
        competencia: n.competencia,
        mensagem: n.mensagem ?? null,
        orientacao:
          n.status === 'autorizada'
            ? 'Nota autorizada. Use nfse_arquivo para o PDF ou o XML.'
            : n.status === 'pendente'
              ? 'Erro transitório: a nota ficou guardada para reenvio. NÃO emita de novo; confira depois pelo app.'
              : 'A Receita rejeitou ou o envio falhou antes de sair. Leia a mensagem, corrija e faça nova prévia.',
      };
    }),
);

const resumoLote = (l: Awaited<ReturnType<typeof previaLote>>) => ({
  loteId: l.loteId,
  ambiente: l.ambienteNome,
  notasReais: l.notaReal,
  situacao: l.situacao,
  ...(l.mensagem ? { motivoDaParada: l.mensagem } : {}),
  totais: l.totais,
  linhas: l.itens.map((i) => ({
    linha: i.n,
    origem: i.origem,
    tomador: i.tomadorNome ? `${i.tomadorNome} (${i.tomadorDocumento})` : null,
    descricao: i.descricao ?? null,
    competencia: i.competencia ?? null,
    valor: i.valor ?? null,
    situacao: i.estado,
    selecionada: i.incluir,
    jaExisteNotaNoMes: i.duplicada,
    ...(i.avisos.length ? { avisos: i.avisos } : {}),
    ...(i.erro ? { erro: i.erro } : {}),
    ...(i.numeroNfse ? { numeroNfse: i.numeroNfse } : {}),
    ...(i.mensagem ? { mensagem: i.mensagem } : {}),
  })),
});

servidor.registerTool(
  'nfse_lote_previa',
  {
    title: 'Montar a prévia de um lote de notas',
    description:
      'Monta e valida várias notas SEM enviar. Informe UMA origem: mensais (todas as notas mensais que faltam no mês), itens (lista de notas, cada uma com base opcional como em nfse_previa) ou planilha (texto com cabeçalho; colunas: documento, nome, valor, descricao, competencia, codigo). Cliente já conhecido só precisa de documento e valor. Devolve o loteId, cada linha com avisos ou erro, a quantidade e o total selecionados. Mostre tudo ao usuário antes de emitir.',
    inputSchema: {
      ambiente: AMBIENTE,
      mensais: z.boolean().optional().describe('true = todas as notas mensais pendentes no mês'),
      itens: z
        .array(z.object({ ...BASE_PEDIDO, competencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }))
        .max(200)
        .optional()
        .describe('Lista de notas'),
      planilha: z.string().optional().describe('Texto da planilha: primeira linha com os nomes das colunas, separadas por tabulação, ponto e vírgula ou vírgula'),
      competencia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('AAAA-MM-DD para as mensais e para as linhas sem competência; padrão: hoje'),
    },
    annotations: { readOnlyHint: true },
  },
  ({ ambiente, mensais, itens, planilha, competencia }) =>
    responder(async () =>
      resumoLote(
        await previaLote(ambiente, {
          ...(mensais ? { mensais: true } : {}),
          ...(planilha !== undefined ? { planilha } : {}),
          ...(itens ? { itens } : {}),
          ...(competencia ? { competencia } : {}),
        }),
      ),
    ),
);

servidor.registerTool(
  'nfse_lote_emitir',
  {
    title: 'Emitir as notas de um lote',
    description:
      'ENVIA à Receita, uma a uma, as notas selecionadas de um lote feito por nfse_lote_previa. Em produção as notas são reais. Chame somente depois de o usuário ver a prévia do lote e confirmar a quantidade e o total nesta conversa: quantidade e total precisam bater com a seleção. Para retomar um lote interrompido, chame de novo com o mesmo loteId; as notas já enviadas não são repetidas.',
    inputSchema: {
      loteId: z.string().describe('O loteId devolvido por nfse_lote_previa'),
      quantidade: z.number().int().positive().optional().describe('Quantas notas o usuário confirmou. Obrigatório para começar; dispensado ao retomar'),
      total: z.number().positive().optional().describe('Valor total, em reais, que o usuário confirmou. Obrigatório para começar; dispensado ao retomar'),
      linhas: z.array(z.number().int().positive()).optional().describe('Linhas a emitir; padrão: todas as válidas que não são duplicadas'),
      permitirDuplicadas: z.array(z.number().int().positive()).optional().describe('Linhas duplicadas que o usuário pediu para emitir mesmo assim'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  ({ loteId, quantidade, total, linhas, permitirDuplicadas }) =>
    responder(async () => {
      const l = resumoLote(
        await emitirLote(loteId, {
          ...(linhas ? { itens: linhas } : {}),
          ...(permitirDuplicadas ? { permitirDuplicadas } : {}),
          ...(quantidade !== undefined ? { quantidade } : {}),
          ...(total !== undefined ? { total } : {}),
        }),
      );
      return {
        ...l,
        orientacao:
          l.situacao === 'concluido'
            ? 'Lote concluído. Mostre ao usuário quantas foram autorizadas, o valor, e cada linha rejeitada ou pulada com o motivo.'
            : 'O lote parou antes do fim. Mostre o motivo e o que já saiu. NÃO monte outro lote com as mesmas notas: depois de o usuário resolver, retome com este mesmo loteId.',
      };
    }),
);

servidor.registerTool(
  'nfse_lote_ver',
  {
    title: 'Ver a situação de um lote',
    description: 'Mostra as linhas e os totais de um lote, sem enviar nada. Útil depois de uma parada.',
    inputSchema: { loteId: z.string() },
    annotations: { readOnlyHint: true },
  },
  ({ loteId }) => responder(() => resumoLote(consultarLote(loteId))),
);

servidor.registerTool(
  'nfse_cancelar',
  {
    title: 'Cancelar uma nota',
    description:
      'Registra na Receita o cancelamento de uma NFS-e real (evento definitivo, não pode ser desfeito). Chame somente depois de o usuário confirmar nesta conversa a nota e a justificativa.',
    inputSchema: {
      nota: z.string().describe('Número ou chave de acesso da NFS-e'),
      motivo: z.enum(['1', '2', '9']).describe('1 = erro na emissão, 2 = serviço não prestado, 9 = outros'),
      justificativa: z.string().min(15).max(255),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  ({ nota, motivo, justificativa }) =>
    responder(() => nfse.cancelarPorChave(resolverNota(nota).chave, motivo, justificativa)),
);

servidor.registerTool(
  'nfse_arquivo',
  {
    title: 'Arquivo da nota (PDF ou XML)',
    description: 'Devolve o caminho, neste computador, do DANFSe em PDF ou do XML de uma nota. O PDF é gerado localmente a partir do XML se ainda não existir.',
    inputSchema: { nota: z.string().describe('Número ou chave de acesso'), tipo: z.enum(['pdf', 'xml']) },
    annotations: { readOnlyHint: true },
  },
  ({ nota, tipo }) => responder(() => arquivoDaNota(nota, tipo)),
);

servidor.registerTool(
  'nfse_salvar_modelo',
  {
    title: 'Salvar um modelo de nota',
    description: 'Guarda um modelo reutilizável (tomador, serviço, valor). Base opcional como em nfse_previa. Modelos mensais entram na lista do que falta emitir a cada mês.',
    inputSchema: { nome: z.string(), mensal: z.boolean().describe('true = nota recorrente todo mês'), ...BASE_PEDIDO },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
  ({ nome, mensal, ...entrada }) =>
    responder(() => {
      const { pedido } = resolverPedido(entrada);
      const modelo = nfse.sanearModelo({ ...pedido, id: entrada.modeloId, nome, recorrencia: mensal ? 'mensal' : null });
      const modelos = store.modelos().filter((m) => m.id !== modelo.id);
      modelos.push(modelo);
      modelos.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      store.salvarModelos(modelos);
      return modelo;
    }),
);

await servidor.connect(new StdioServerTransport());

const sair = (): void => void nfse.encerrar().finally(() => process.exit(0));
process.on('SIGINT', sair);
process.on('SIGTERM', sair);
process.stdin.on('close', sair);
