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

### Lote

Várias notas de uma vez são uma fila local (`src/lote.ts`), porque a API nacional recebe uma DPS por chamada.

1. A prévia do lote monta cada linha (mensais do mês, planilha ou lista da conversa), roda a mesma prévia da nota avulsa e guarda o resultado em `data/lotes.json`, com a impressão digital de cada linha. Nada é enviado.
2. A emissão só começa se a quantidade e o total informados baterem com a seleção.
3. Cada nota é enviada pelo mesmo caminho da nota avulsa. Antes do envio a prévia é refeita e a impressão digital conferida; se os dados da empresa mudaram, o lote para.
4. O estado de cada linha é gravado antes e depois do envio. Uma linha que ficou "enviando" (app fechado no meio) não é reenviada: fica marcada para conferência.
5. O lote para sozinho em falha anterior ao envio (numeração, certificado, rede), em erro transitório da Receita e depois de três rejeições seguidas. Continuar usa o mesmo lote e não repete nota.

A tela chama a emissão com uma nota por vez para mostrar o andamento e permitir parar; a conversa envia todas em uma chamada.

## Leitura das notas

- Cliente de Produção separado, só para consulta, que funciona mesmo com a emissão bloqueada.
- Lê em lotes a partir do último NSU, com até 80 lotes por leitura e progresso gravado a cada lote.
- O servidor de leitura muitas vezes demora mais de 10 segundos para aceitar a conexão. Cada lote é tentado até 8 vezes, com conexão nova.
- Quando não há mais documentos, guarda o horário e só consulta de novo depois de uma hora.
- Notas em que a empresa é emitente entram no histórico; eventos de cancelamento marcam a nota; notas em que ela é tomadora são contadas.
- Cliente recorrente: nota em 3 dos últimos 6 meses, ou nos 2 meses mais recentes seguidos.

## Servidor MCP

Ferramentas: `nfse_status`, `nfse_rotina`, `nfse_ler_receita`, `nfse_clientes`, `nfse_notas`, `nfse_previa`, `nfse_emitir`, `nfse_lote_previa`, `nfse_lote_emitir`, `nfse_lote_ver`, `nfse_cancelar`, `nfse_arquivo` e `nfse_salvar_modelo`. A emissão exige o identificador de uma prévia feita na mesma sessão.

### Ligação com o Claude desktop

O Claude desktop lê os servidores locais de `claude_desktop_config.json`, em `mcpServers`. A página grava ali a entrada `nfse` quando a pessoa clica em "Ligar no Claude desktop":

- Windows: `%APPDATA%\Claude\` e, se o Claude estiver instalado como pacote, também `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\Claude\`, que é o arquivo que o pacote lê. macOS: `~/Library/Application Support/Claude/`. Linux: `~/.config/Claude/`.
- A entrada vai em todos os arquivos que existirem. Se nenhum existir, a página cria o primeiro da lista.
- Antes de gravar, todos os arquivos são lidos e validados; um JSON inválido interrompe tudo sem alterar nada. Cada arquivo alterado ganha uma cópia `.bak` do conteúdo anterior. As outras chaves e os outros servidores são mantidos.
- O comando é o Node.js que roda o motor, com caminho completo.
- Depois de gravar, a página sobe o servidor com o mesmo comando, a partir da pasta pessoal, envia `initialize` e `tools/list` e mostra a versão e a quantidade de ferramentas. Esse teste não fala com a Receita.
- O estado mostrado (ligado, não ligado, ligado a outro motor) vem do primeiro arquivo que existir.

O Claude só lê a configuração ao abrir, então é preciso fechá-lo por completo e abrir de novo.
