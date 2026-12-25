import { memo } from 'react'
import { Group, Rect, Ellipse, Arrow, Text, Circle } from 'react-konva'

export const LABELED = ['sticky', 'text', 'rect', 'ellipse', 'frame']

// Draws one board object (any of the six types) as a Konva group at its own position
function ObjectNode({ o, canDrag, simple, register, onPress, onEdit, onDragStart, onDragMove, onDragEnd, badge, onBadge }) {
  const { type, w, h, text } = o
  const typeable = type === 'sticky' || type === 'text'
  const shown = text || (canDrag && typeable ? 'Double-click to type' : '')
  return (
    <Group id={o.id} ref={(n) => register(o.id, n)} x={o.x} y={o.y} draggable={canDrag}
      onMouseDown={(e) => onPress(o.id, e)} onDragStart={() => onDragStart(o.id)}
      onDragMove={(e) => onDragMove(o.id, e.target)} onDragEnd={onDragEnd}
      onDblClick={() => onEdit(o.id)} onDblTap={() => onEdit(o.id)}>
      {/* crisp shadow: a blurred one is slow to draw */}
      {type === 'sticky' && <Rect width={w} height={h} fill="#ffe066" perfectDrawEnabled={false} shadowForStrokeEnabled={false}
        {...(simple ? {} : { shadowOpacity: 0.25, shadowBlur: 0, shadowOffsetY: 3 })} />}
      {type === 'rect' && <Rect width={w} height={h} fill="#dbeafe" stroke="#1d4ed8" strokeWidth={2} />}
      {type === 'ellipse' && <Ellipse x={w / 2} y={h / 2} radiusX={Math.abs(w) / 2} radiusY={Math.abs(h) / 2} fill="#dcfce7" stroke="#15803d" strokeWidth={2} />}
      {type === 'frame' && <Rect width={w} height={h} stroke="#64748b" strokeWidth={2} dash={[10, 6]} hitStrokeWidth={16} />}
      {type === 'text' && <Rect width={w} height={h} fill="transparent" />}
      {type === 'connector' && <Arrow points={[0, 0, w, h]} stroke="#334155" fill="#334155" strokeWidth={3} hitStrokeWidth={16} pointerLength={12} pointerWidth={12} />}
      {type !== 'connector' && !simple && (
        <Text text={shown} opacity={text ? 1 : 0.45} width={w} height={h} padding={type === 'frame' ? 8 : 14}
          align={type === 'ellipse' ? 'center' : 'left'} verticalAlign={type === 'ellipse' ? 'middle' : 'top'}
          fontSize={type === 'text' ? 22 : 16} fontStyle={type === 'frame' ? 'bold' : 'normal'}
          lineHeight={1.3} fill="#1f2933" listening={false} />
      )}
      {badge && ( // number of comment threads on this object; blue = something still open
        <Group x={type === 'connector' ? 0 : Math.max(w, 0)} y={-6} onMouseDown={(e) => { e.cancelBubble = true }}
          onClick={(e) => { e.cancelBubble = true; onBadge(o.id) }} onTap={() => onBadge(o.id)}>
          <Circle radius={11} fill={badge.open ? '#2563eb' : '#94a3b8'} />
          <Text text={String(badge.total)} fill="#fff" fontSize={12} width={22} height={22} offsetX={11} offsetY={11} align="center" verticalAlign="middle" listening={false} />
        </Group>
      )}
    </Group>
  )
}

const same = (a, b) => a.o === b.o || (a.o.id === b.o.id && a.o.type === b.o.type && a.o.x === b.o.x && a.o.y === b.o.y
  && a.o.w === b.o.w && a.o.h === b.o.h && a.o.text === b.o.text)
// handlers are stable, so only data matters
export default memo(ObjectNode, (a, b) => same(a, b) && a.canDrag === b.canDrag && a.simple === b.simple
  && a.badge?.open === b.badge?.open && a.badge?.total === b.badge?.total)
