# Termos de uso e privacidade

Rascunho inicial. Quem publica o projeto é responsável por revisar este texto.

## O que é

O Emissor NFS-e aberto é um software livre e independente para emitir NFS-e pelo padrão nacional. Não é um produto oficial da Receita Federal, do Emissor Nacional nem da Anthropic, e não tem vínculo com eles.

## Seus dados

- O certificado digital, a senha, as notas e o histórico ficam só na pasta do motor, no seu computador.
- O app fala apenas com os servidores oficiais da NFS-e Nacional (Sefin Nacional e ADN) e, na instalação, com o registro npm para baixar as dependências.
- Nenhum dado é enviado ao autor do projeto. Não há telemetria.
- A senha do certificado fica em um arquivo local (`config-local.json`), protegida só pela permissão de arquivo do seu usuário. Proteja o acesso ao computador e nunca compartilhe a pasta do motor.

## Acesso ao computador

O app instalado pede acesso total a arquivos e comandos, porque precisa ler o certificado e executar o motor. Esse acesso é concedido por você, no seu próprio Claude, e pode ser retirado a qualquer momento nas permissões do app. Leia o código antes de instalar.

## Responsabilidade

- Você é responsável pelas notas que emite. Confira cada prévia antes de enviar.
- Os impostos mostrados são estimativas e não substituem a contabilidade.
- O software é oferecido como está, sem garantia de funcionamento, de adequação ou de atualização quando a Receita mudar as regras (veja a licença).
- Quem copiar e alterar o app passa a responder pela própria versão.

## Contato

Dúvidas e problemas: abra uma issue no repositório. Não publique certificado, senha, XML de nota ou dados de clientes em issues.
