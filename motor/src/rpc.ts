/**
 * Porta de entrada para o app do Claude: uma ação por execução.
 * Lê um JSON de stdin ({ acao, ... }) e escreve UMA linha JSON em stdout:
 *   {"ok":true,"dado":...}  ou  {"ok":false,"erro":"...","status":400}
 * Nada sensível passa pela linha de comando: tudo vai por stdin.
 */
import { VERSAO_MOTOR } from './versao.ts';
import * as nfse from './nfse.ts';
import { ErroApp } from './nfse.ts';
import { acharNoHistorico, arquivoDaNota, buscarNotas, resolverNota } from './conversa.ts';
import { aprendizado, sincronizar } from './historico.ts';
import { consultarLote, descartarLote, emitirLote, gradeDaPlanilha, loteAberto, previaLote } from './lote.ts';
import { rotina } from './rotina.ts';
import { prepararDados, store } from './store.ts';

async function lerEntrada(): Promise<Record<string, any>> {
  const partes: Buffer[] = [];
  for await (const p of process.stdin) partes.push(p as Buffer);
  const texto = Buffer.concat(partes).toString('utf8').trim();
  try {
    return texto ? JSON.parse(texto) : {};
  } catch {
    throw new ErroApp('Entrada não é JSON.');
  }
}

async function executar(e: Record<string, any>): Promise<unknown> {
  const amb = e.ambiente ?? 'simulado';
  switch (e.acao) {
    case 'tudo': {
      const est = nfse.estado();
      return {
        rotina: rotina(store.historico(), est.empresa, est.hoje, est.certificado.validoAte),
        versaoMotor: VERSAO_MOTOR,
        estado: est,
        config: nfse.configVisivel(),
        modelos: store.modelos(),
        notas: store.notas().filter((n) => n.ambiente === nfse.exigirAmbiente(amb)),
        pendencias: nfse.pendencias(amb),
        historico: aprendizado(store.historico(), store.modelos(), nfse.hojeBrasilia().slice(0, 7)),
        loteAberto: loteAberto(amb),
      };
    }
    case 'sincronizar':
      return sincronizar();
    case 'buscarNotas':
      return buscarNotas({ busca: e.busca, de: e.de, ate: e.ate, limite: e.limite, incluirCanceladas: true });
    case 'notaDoHistorico':
      return acharNoHistorico(e.ref);
    case 'arquivoNota':
      return arquivoDaNota(e.ref, e.tipo);
    case 'cancelarChave':
      return nfse.cancelarPorChave(resolverNota(e.ref).chave, e.cMotivo, e.xMotivo);
    case 'salvarConfig':
      nfse.salvarConfig(e.config ?? {});
      return { ok: true };
    case 'salvarEmpresa': {
      const empresa = nfse.sanearEmpresa(e.empresa ?? {});
      store.salvarEmpresa(empresa);
      return { empresa, problemas: nfse.validarEmpresa(empresa) };
    }
    case 'salvarModelo': {
      const modelo = nfse.sanearModelo(e.modelo ?? {});
      const modelos = store.modelos().filter((m) => m.id !== modelo.id);
      modelos.push(modelo);
      modelos.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      store.salvarModelos(modelos);
      return modelo;
    }
    case 'excluirModelo':
      store.salvarModelos(store.modelos().filter((m) => m.id !== String(e.id)));
      return { ok: true };
    case 'previa':
      return nfse.previa(amb, e.pedido);
    case 'emitir': {
      // Refaz a prévia neste processo e só envia se for idêntica à que a pessoa viu.
      const p = await nfse.previa(amb, e.pedido);
      if (!e.confere || p.confere !== e.confere) {
        throw new ErroApp('Os dados mudaram desde a prévia. Gere a prévia de novo antes de emitir.', 409);
      }
      return nfse.emitir(p.previaId, { permitirDuplicada: e.permitirDuplicada === true });
    }
    case 'lotePrevia':
      return previaLote(amb, {
        ...(e.mensais === true ? { mensais: true } : {}),
        ...(typeof e.planilha === 'string' ? { planilha: e.planilha } : {}),
        ...(Array.isArray(e.itens) ? { itens: e.itens } : {}),
        ...(e.competencia ? { competencia: String(e.competencia) } : {}),
      });
    case 'loteEmitir':
      return emitirLote(e.loteId, {
        ...(Array.isArray(e.itens) ? { itens: e.itens } : {}),
        ...(Array.isArray(e.permitirDuplicadas) ? { permitirDuplicadas: e.permitirDuplicadas } : {}),
        ...(e.quantidade !== undefined ? { quantidade: Number(e.quantidade) } : {}),
        ...(e.total !== undefined ? { total: Number(e.total) } : {}),
        ...(e.max !== undefined ? { max: Number(e.max) } : {}),
      });
    case 'lotePlanilha':
      return gradeDaPlanilha(e.planilha);
    case 'loteVer':
      return consultarLote(e.loteId);
    case 'loteDescartar':
      return descartarLote(e.loteId);
    case 'conferir':
      return nfse.conferir(String(e.id));
    case 'cancelar':
      return nfse.cancelar(String(e.id), e.cMotivo, e.xMotivo);
    case 'reenviar':
      return nfse.reenviarPendentes(amb);
    case 'arquivo':
      return { caminho: await nfse.caminhoArquivo(String(e.id), e.tipo) };
    default:
      throw new ErroApp(`Ação desconhecida: ${String(e.acao)}`);
  }
}

let saida: unknown;
try {
  prepararDados();
  saida = { ok: true, dado: await executar(await lerEntrada()) };
} catch (e) {
  saida =
    e instanceof ErroApp
      ? { ok: false, erro: e.message, status: e.status }
      : { ok: false, erro: `Erro interno: ${e instanceof Error ? e.message : String(e)}`, status: 500 };
} finally {
  await nfse.encerrar();
}
process.stdout.write(`${JSON.stringify(saida)}\n`);
