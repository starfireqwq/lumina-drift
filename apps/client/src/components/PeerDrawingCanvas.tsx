import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { compareDrawingOperations, PeerDrawingRoom, type DrawingOperation } from '../engine/p2p/PeerDrawingRoom';

export function PeerDrawingCanvas() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const room = useRef<PeerDrawingRoom | null>(null);
  const pointer = useRef<{ id: number; point: [number, number] } | null>(null);
  const [count, setCount] = useState(0);
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [relayOnly, setRelayOnly] = useState(false);
  const [color, setColor] = useState('#202d42');

  useEffect(() => {
    const surface = canvas.current;
    const context = surface?.getContext('2d');
    if (!surface || !context) return;
    const operations: DrawingOperation[] = [];
    const paint = ({ from, to, color: ink, width }: DrawingOperation) => {
      const x = from[0] * surface.width;
      const y = from[1] * surface.height;
      context.beginPath();
      if (from[0] === to[0] && from[1] === to[1]) {
        context.fillStyle = ink;
        context.arc(x, y, width / 2, 0, 2 * Math.PI);
        context.fill();
      } else {
        context.strokeStyle = ink;
        context.lineWidth = width;
        context.lineCap = 'round';
        context.moveTo(x, y);
        context.lineTo(to[0] * surface.width, to[1] * surface.height);
        context.stroke();
      }
    };
    const session = new PeerDrawingRoom((added) => {
      const ordered = added.sort(compareDrawingOperations);
      const last = operations.at(-1);
      for (const operation of ordered) operations.push(operation);
      if (last && compareDrawingOperations(last, ordered[0]) > 0) {
        operations.sort(compareDrawingOperations);
        context.clearRect(0, 0, surface.width, surface.height);
        operations.forEach(paint);
      } else {
        ordered.forEach(paint);
      }
    }, setCount, () => setError('连接没有建立。请重新交换邀请码和应答码。直连反复失败时，可配置双方能访问的 TURN 后重试。'));
    room.current = session;
    const disconnect = () => session.close();
    window.addEventListener('pagehide', disconnect);
    return () => {
      window.removeEventListener('pagehide', disconnect);
      room.current = null;
      session.close();
    };
  }, []);

  const run = async (action: (session: PeerDrawingRoom) => Promise<string | void>) => {
    const session = room.current;
    if (!session || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await action(session);
      if (typeof result === 'string') setOutput(result);
      setReady(true);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : '连接失败';
      if (message === 'TURN_REQUIRED') {
        setError('请先在主应用的 P2P 网络设置中填写 TURN 地址和凭据。');
      } else if (message === 'TURN_UNAVAILABLE') {
        setError('没有从 TURN 获取到可用的中继地址，请检查网络和凭据后重试。');
      } else {
        setError(message);
      }
    } finally {
      setBusy(false);
    }
  };

  const position = (event: PointerEvent<HTMLCanvasElement>): [number, number] => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return [clamp((event.clientX - bounds.left) / bounds.width), clamp((event.clientY - bounds.top) / bounds.height)];
  };

  return (
    <main className="mx-auto h-dvh max-w-6xl space-y-4 overflow-y-auto p-4 text-neutral-100">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">无房主共绘 · 实验画布</h1>
        <div className="flex items-center gap-3">
          <output aria-label="连接数">{count} 条连接</output>
          <a href="?" className="text-cyan-300 underline">返回主应用</a>
        </div>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="rounded bg-cyan-800 px-3 py-2" disabled={busy}
          onClick={() => void run((session) => session.invite(relayOnly))}>生成邀请</button>
        <button type="button" className="rounded bg-neutral-800 px-3 py-2" disabled={busy || !input.trim()}
          onClick={() => void run((session) => session.join(input, relayOnly))}>接收邀请并生成应答</button>
        <button type="button" className="rounded bg-neutral-800 px-3 py-2" disabled={busy || !input.trim()}
          onClick={() => void run((session) => session.accept(input))}>确认应答</button>
        <button type="button" className="rounded bg-neutral-800 px-3 py-2" disabled={busy || count === 0}
          onClick={() => room.current?.close()}>断开连接</button>
        <button type="button" className="rounded bg-neutral-800 px-3 py-2" disabled={!ready}
          onClick={() => {
            if (!canvas.current) return;
            const link = document.createElement('a');
            link.href = canvas.current.toDataURL();
            link.download = 'peer-drawing.png';
            link.click();
          }}>保存 PNG</button>
        <label className="ml-auto flex items-center gap-2">画笔颜色
          <input type="color" value={color} onChange={(event) => setColor(event.target.value)} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm text-neutral-300">
        <input type="checkbox" checked={relayOnly} disabled={busy}
          onChange={(event) => setRelayOnly(event.target.checked)} />
        新连接仅使用 TURN 中继
      </label>
      <div className="grid gap-2 sm:grid-cols-2">
        <textarea aria-label="接收到的邀请或应答" placeholder="粘贴收到的邀请或应答" value={input}
          onChange={(event) => setInput(event.target.value)} className="rounded bg-neutral-800 p-2 font-mono text-xs" />
        <textarea aria-label="生成的邀请或应答" placeholder="将生成的内容发给对方" readOnly value={output}
          onFocus={(event) => event.target.select()} className="rounded bg-neutral-800 p-2 font-mono text-xs" />
      </div>
      <p className="text-sm text-neutral-300">三人共绘时，请让每两位成员都交换一次邀请和应答。断线后可重新交换，连接会同步双方的画笔记录。</p>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      <canvas ref={canvas} aria-label="共绘画布" width={1024} height={720}
        className="h-auto w-full touch-none rounded bg-white"
        onPointerDown={(event) => {
          if (!ready || event.button !== 0 || pointer.current) return;
          const point = position(event);
          pointer.current = { id: event.pointerId, point };
          event.currentTarget.setPointerCapture(event.pointerId);
          room.current?.draw({ from: point, to: point, color, width: 4 });
        }}
        onPointerMove={(event) => {
          const previous = pointer.current;
          if (previous?.id !== event.pointerId) return;
          const point = position(event);
          room.current?.draw({ from: previous.point, to: point, color, width: 4 });
          pointer.current = { id: event.pointerId, point };
        }}
        onLostPointerCapture={(event) => {
          if (pointer.current?.id === event.pointerId) pointer.current = null;
        }}
      />
    </main>
  );
}
