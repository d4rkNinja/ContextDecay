import { useMemo } from 'react'
import ReactFlow, { Background, Controls, type Edge, type Node } from 'reactflow'
import type { AgentRoleId, BenchmarkEvent } from '@/types'

const ROLE_LABELS: Partial<Record<AgentRoleId, string>> = {
  primary: 'primary',
  planner: 'planner',
  executor: 'executor',
  reviewer: 'reviewer',
  recovery: 'recovery',
  compactor: 'compactor',
  evaluator: 'evaluator',
}

export function AgentTopology({ roles, events, running }: { roles: AgentRoleId[]; events: BenchmarkEvent[]; running: boolean }) {
  const activeAgent = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]
      if (event.type === 'handoff') {
        const payload = event.payload as { to?: string }
        if (payload.to) return payload.to
      }
      if (event.type === 'agent.updated') {
        const payload = event.payload as { agentName?: string }
        if (payload.agentName) return payload.agentName
      }
    }
    return running ? 'primary' : undefined
  }, [events, running])

  const nodes = useMemo<Node[]>(() => {
    const all = ['primary', ...roles.filter((role) => role !== 'primary')]
    const unique = [...new Set(all)]
    const specialists = unique.filter((role) => role !== 'primary')
    return unique.map((role, index) => {
      const isPrimary = role === 'primary'
      const angle = (index / Math.max(1, specialists.length)) * Math.PI * 2
      const position = isPrimary
        ? { x: 130, y: 80 }
        : { x: 130 + Math.cos(angle) * 105, y: 80 + Math.sin(angle) * 62 }
      const active = activeAgent === role
      return {
        id: role,
        position,
        data: { label: `${ROLE_LABELS[role as AgentRoleId] ?? role}${active ? ' ●' : ''}` },
        draggable: true,
        style: {
          width: 92,
          padding: '4px 6px',
          fontFamily: 'ui-monospace, monospace',
          fontSize: 10,
          textTransform: 'uppercase',
          letterSpacing: '0.04em',
          borderRadius: 2,
          border: active ? '1px solid var(--color-foreground)' : '1px solid var(--color-border)',
          background: active ? 'var(--color-foreground)' : 'var(--color-card)',
          color: active ? 'var(--color-background)' : 'var(--color-foreground)',
        },
      }
    })
  }, [roles, activeAgent])

  const edges = useMemo<Edge[]>(
    () =>
      nodes
        .filter((node) => node.id !== 'primary')
        .map((node) => ({
          id: `primary-${node.id}`,
          source: 'primary',
          target: node.id,
          animated: activeAgent === node.id,
          style: { stroke: 'var(--color-border)', strokeWidth: 1 },
        })),
    [nodes, activeAgent],
  )

  return (
    <div className="h-48 w-full border border-border bg-card">
      <ReactFlow nodes={nodes} edges={edges} fitView proOptions={{ hideAttribution: true }} nodesDraggable nodesConnectable={false} elementsSelectable>
        <Background gap={16} size={1} color="var(--color-border)" />
        <Controls showInteractive={false} position="bottom-right" />
      </ReactFlow>
    </div>
  )
}
