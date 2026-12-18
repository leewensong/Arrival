import { useRef, type PointerEvent as ReactPointerEvent } from "react";

const RADIUS = 44;

interface Props {
  /** x 右为正，y 前为正，范围 [-1, 1] */
  onChange: (x: number, y: number) => void;
}

/** 虚拟摇杆：左下角，控制前后左右移动（R7.1）。 */
export default function TouchJoystick({ onChange }: Props) {
  const baseRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const pointerId = useRef<number | null>(null);

  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const base = baseRef.current;
    if (!base) return;
    const rect = base.getBoundingClientRect();
    let dx = event.clientX - (rect.left + rect.width / 2);
    let dy = event.clientY - (rect.top + rect.height / 2);
    const length = Math.hypot(dx, dy);
    if (length > RADIUS) {
      dx = (dx / length) * RADIUS;
      dy = (dy / length) * RADIUS;
    }
    knobRef.current?.style.setProperty("transform", "translate(" + dx + "px, " + dy + "px)");
    onChange(dx / RADIUS, -dy / RADIUS);
  };

  const release = () => {
    pointerId.current = null;
    knobRef.current?.style.setProperty("transform", "translate(0px, 0px)");
    onChange(0, 0);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (pointerId.current !== null) return;
    event.stopPropagation();
    pointerId.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 指针已释放，或是合成事件：没有可捕获的指针
    }
    move(event);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== pointerId.current) return;
    move(event);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== pointerId.current) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    release();
  };

  return (
    <div
      className="joystick"
      ref={baseRef}
      role="group"
      aria-label="移动摇杆"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className="joystick-knob" ref={knobRef} />
    </div>
  );
}
