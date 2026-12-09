import { describe, expect, it } from 'vitest';
import { CaixaRobotLiveService, parseLiveInput } from '../../src/app/services/caixa-robot-live.service.js';

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

const frame = { image: 'abc', width: 1280, height: 720 };

describe('tela ao vivo do robô CAIXA', () => {
  it('sem ninguém olhando, o robô não manda tela e o site não recebe imagem', () => {
    const time = clock();
    const live = new CaixaRobotLiveService(time.now);

    expect(live.robotSync({ operator: 'RAFAEL' }).viewerActive).toBe(false);
    // A tela que chega sem ninguém olhando não fica guardada.
    live.robotSync({ frame });
    expect(live.view().frame).toBeNull();
  });

  it('admin abre a tela: o robô passa a mandar imagens e recebe cliques e teclas', () => {
    const time = clock();
    const live = new CaixaRobotLiveService(time.now);
    live.robotSync({ operator: null });

    expect(live.view()).toMatchObject({ frame: null, robotConnected: true, busy: false });
    expect(live.robotSync({ frame }).viewerActive).toBe(true);
    expect(live.view().frame).toMatchObject({ image: 'abc', width: 1280, height: 720 });

    live.queue({ type: 'click', x: 10, y: 20 });
    live.queue({ type: 'text', text: 'segredo' });
    live.queue({ type: 'key', key: 'Enter' });

    expect(live.robotSync({ operator: 'RAFAEL' }).commands).toEqual([
      { type: 'click', x: 10, y: 20 },
      { type: 'text', text: 'segredo' },
      { type: 'key', key: 'Enter' },
    ]);
    // Entregues uma vez só.
    expect(live.robotSync({}).commands).toEqual([]);
    expect(live.currentOperator).toBeNull();
  });

  it('guarda o operador logado', () => {
    const live = new CaixaRobotLiveService();
    live.robotSync({ operator: ' RAFAEL ' });
    expect(live.currentOperator).toBe('RAFAEL');
    expect(live.view().operator).toBe('RAFAEL');
  });

  it('recusa comandos com o robô cadastrando ou desconectado', () => {
    const time = clock();
    const live = new CaixaRobotLiveService(time.now);

    expect(() => live.queue({ type: 'reload' })).toThrow(/desconectado/);

    live.robotSync({ busy: true });
    expect(() => live.queue({ type: 'reload' })).toThrow(/cadastrando/);

    live.robotSync({ busy: false });
    time.advance(20_000);
    expect(() => live.queue({ type: 'reload' })).toThrow(/desconectado/);
  });

  it('descarta comandos velhos e para de pedir tela quando o admin fecha', () => {
    const time = clock();
    const live = new CaixaRobotLiveService(time.now);
    live.robotSync({});
    live.view();
    live.queue({ type: 'key', key: 'Tab' });
    time.advance(31_000);

    const sync = live.robotSync({});
    expect(sync.commands).toEqual([]);
    expect(sync.viewerActive).toBe(false);
  });

  it('valida os comandos do site', () => {
    expect(parseLiveInput({ type: 'click', x: 10.4, y: 20.6 })).toEqual({ type: 'click', x: 10, y: 21 });
    expect(parseLiveInput({ type: 'key', key: 'Backspace' })).toEqual({ type: 'key', key: 'Backspace' });
    expect(() => parseLiveInput({ type: 'key', key: 'Control' })).toThrow();
    expect(() => parseLiveInput({ type: 'text', text: '' })).toThrow();
    expect(() => parseLiveInput({ type: 'click', x: -1, y: 0 })).toThrow();
    expect(() => parseLiveInput({ type: 'goto', url: 'x' })).toThrow();
  });
});

describe('robô desligado', () => {
  it('não mostra a última tela nem o operador de quando estava ligado', () => {
    const time = clock();
    const live = new CaixaRobotLiveService(time.now);
    live.view();
    live.robotSync({ frame, operator: 'RAFAEL' });
    expect(live.view().frame).not.toBeNull();

    time.advance(20_000);
    expect(live.view()).toMatchObject({ frame: null, operator: null, robotConnected: false });
  });
});
