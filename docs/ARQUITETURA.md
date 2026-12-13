# Arquitetura

## As peças

1. **Página do app.** Um único arquivo HTML publicado como artefato do Claude e instalado como app de desktop. Tem a interface e, embutidos, os arquivos do motor.
2. **Motor.** Programa Node.js em TypeScript, gravado pela página numa pasta do computador (por padrão, `emissor-nfse` na pasta pessoal). Só ele lê o certificado, assina e fala com a Receita.
3. **Receita.** API da Sefin Nacional (emissão, consulta, cancelamento) e ADN (leitura das notas já emitidas e recebidas).
4. **Servidor MCP.** Segundo ponto de entrada do mesmo motor, iniciado pelo Claude desktop.

A página nunca fala com a Receita. Ela inicia o motor, entrega um pedido e lê a resposta.

## Página e motor

- O artefato declara a capacidade `desktop`; o HTML traz a tag `claude-artifacts-manifest` com a permissão `full-access`.
- Fora do app instalado, a página abre uma demonstração com dados fictícios.
- Cada ação é um processo novo: `node src/rpc.ts`, com o pedido em JSON na entrada padrão e uma linha JSON de resposta (`{"ok": true, "dado": ...}` ou `{"ok": false, "erro": "...", "status": 400}`).
- A senha do certificado viaja só pela entrada padrão, na ação de salvar ajustes.
- O motor exige Node 22.19 ou mais novo. Se o do sistema for mais antigo, a página baixa pelo npm um Node 22 próprio para dentro de `runtime/`.

## Dados locais

- `config-local.json`: caminho e senha do certificado, liberação da Produção e leiaute de Produção. Permissão restrita ao usuário.
- `data/empresa.json`, `modelos.json`, `notas.json`, `contador.json`, `pendentes.json`, `historico.json` e `data/notas/` (XML e PDF).
- Gravação atômica (arquivo temporário e troca de nome) e uma fila única para emissões, cancelamentos e leituras.

## Integração com a Receita

- Toda a comunicação usa a biblioteca `open-nfse` na versão exata 0.12.1: montagem da DPS, validação no esquema oficial, assinatura, conexão com certificado de cliente e leitura das respostas.
- Um cliente por ambiente: Simulado (cliente falso, sem rede), Produção Restrita e Produção. Leiaute `nt009`; na Produção, `nt004` fica como opção durante a transição.
- A consulta de CEP a terceiros fica desligada em toda chamada.
- Os clientes são fechados ao fim de cada ação, para o processo terminar.

### Prévia

Valida o pedido e a empresa, monta os parâmetros (competência ao meio-dia de Brasília), gera e valida o XML e, fora do Simulado, assina sem enviar. Verifica duplicidade no mês e devolve um identificador de uso único, válido por 15 minutos, com uma impressão digital do que foi conferido.

### Emissão

1. Refaz a prévia e compara a impressão digital.
2. Reserva o número da DPS perguntando à Receita se ele já existe.
3. Grava a nota como pendente.
4. Envia com data e hora um minuto no passado.
5. Trata o resultado: autorizada, erro passageiro (fica pendente para reenvio), rejeição (com os códigos da Receita) ou autorizada com resposta ilegível (nunca reemitir).

### Leitura das notas

- Cliente de Produção separado, só para consulta, que funciona mesmo com a emissão bloqueada.
- Lê em lotes a partir do último NSU, com até 80 lotes por leitura e progresso gravado a cada lote.
- O servidor de leitura muitas vezes demora mais de 10 segundos para aceitar a conexão. Cada lote é tentado até 8 vezes, com conexão nova.
- Quando não há mais documentos, guarda o horário e só consulta de novo depois de uma hora.
- Notas em que a empresa é emitente entram no histórico; eventos de cancelamento marcam a nota; notas em que ela é tomadora são contadas.
- Cliente recorrente: nota em 3 dos últimos 6 meses, ou nos 2 meses mais recentes seguidos.

## Servidor MCP

Ferramentas: `nfse_status`, `nfse_rotina`, `nfse_ler_receita`, `nfse_clientes`, `nfse_notas`, `nfse_previa`, `nfse_emitir`, `nfse_cancelar`, `nfse_arquivo` e `nfse_salvar_modelo`. A emissão exige o identificador de uma prévia feita na mesma sessão.
