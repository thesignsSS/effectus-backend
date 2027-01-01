# Instalador do robô CAIXA Aqui

Para pôr o robô em um computador novo. Usa-se **uma vez só** em cada um: depois o
robô busca as versões novas no GitHub sozinho (ver `robo-caixaaqui/README.md`).

1. Baixe `Instalar-Robo-CAIXA.bat` e dê dois cliques (sem "Executar como administrador").
   Se o Windows avisar que não reconhece o aplicativo: "Mais informações" → "Executar assim mesmo".
2. Confirme a instalação dos programas que faltarem (Node.js, Git e Google Chrome).
3. Cole a chave do robô quando ele pedir. Ela não aparece na tela.
4. Espere o "PRONTO!". O computador aparece no site em Propostas → "Entrar no CAIXA Aqui".

O instalador não leva o robô nem a chave dentro: baixa a versão mais nova da `main`
na hora. Só precisa mudar se o jeito de instalar mudar. Instala em
`%USERPROFILE%\effectus`. Se parar no meio, é só abrir de novo.

## Testar sem instalar

Com `ROBO_TESTE_PASTA`, `ROBO_TESTE_SERVIDOR` e `ROBO_TESTE_CHAVE` definidos,
`Instalar-Robo-CAIXA.bat teste` monta tudo nessa pasta, sem instalar programas,
sem atalho e sem ligar o robô.
