import React, { useMemo, useState } from 'react';
import { ChevronRight, ChevronDown } from 'lucide-react';
import { cn } from '@lib/utils';
import { computeDiff, type DiffNode } from '@lib/json-diff';

interface JsonDiffViewerProps {
  oldValue: unknown;
  newValue: unknown;
  className?: string;
}

const DiffNodeView: React.FC<{ node: DiffNode; level?: number }> = ({ node, level = 0 }) => {
  const [isExpanded, setIsExpanded] = useState(true);

  const indent = level * 16;
  const hasChildren = node.children && node.children.length > 0;

  if (node.type === 'unchanged') {
    return (
      <div style={{ marginLeft: indent }} className="text-muted-foreground font-mono text-xs whitespace-pre-wrap opacity-60">
        {node.key}: {typeof node.value === 'object' && node.value !== null ? '...' : String(node.value)}
      </div>
    );
  }

  if (node.type === 'added') {
    return (
      <div style={{ marginLeft: indent }} className="bg-success/10 text-success font-mono text-xs whitespace-pre-wrap p-1 rounded my-0.5 break-all">
        + {node.key}: {typeof node.value === 'object' ? JSON.stringify(node.value) : String(node.value)}
      </div>
    );
  }

  if (node.type === 'removed') {
    return (
      <div style={{ marginLeft: indent }} className="bg-destructive/10 text-destructive font-mono text-xs whitespace-pre-wrap p-1 rounded my-0.5 break-all">
        - {node.key}: {typeof node.value === 'object' ? JSON.stringify(node.value) : String(node.value)}
      </div>
    );
  }

  // Modified
  if (hasChildren) {
    return (
      <div className="my-0.5">
        <div
          className="flex items-center cursor-pointer hover:bg-muted/50 rounded p-1 [@media(hover:none)]:min-h-11 select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          style={{ marginLeft: indent }}
          onClick={() => setIsExpanded(!isExpanded)}
          role="button"
          tabIndex={0}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? `Collapse ${node.key}` : `Expand ${node.key}`}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setIsExpanded(!isExpanded);
            }
          }}
        >
          {isExpanded ? <ChevronDown className="w-3 h-3 mr-1 shrink-0" aria-hidden="true" /> : <ChevronRight className="w-3 h-3 mr-1 shrink-0" aria-hidden="true" />}
          <span className="font-mono text-xs font-bold text-primary break-all">{node.key}</span>
        </div>
        {isExpanded && (
          <div>
            {node.children!.map((child, i) => (
              <DiffNodeView key={i} node={child} level={level + 1} />
            ))}
          </div>
        )}
      </div>
    );
  }

  // Primitive modification (leaf node)
  return (
    <div style={{ marginLeft: indent }} className="font-mono text-xs p-1 my-0.5">
      <span className="font-bold">{node.key}:</span>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
        <div className="bg-destructive/10 text-destructive p-1 rounded break-all">
          - {JSON.stringify(node.oldValue)}
        </div>
        <div className="bg-success/10 text-success p-1 rounded break-all">
          + {JSON.stringify(node.newValue)}
        </div>
      </div>
    </div>
  );
};

export const JsonDiffViewer: React.FC<JsonDiffViewerProps> = ({ oldValue, newValue, className }) => {
  const diffTree = useMemo(() => computeDiff(oldValue, newValue, 'root'), [oldValue, newValue]);

  return (
    <div className={cn("overflow-auto max-h-[60vh] p-2 bg-background border rounded-md", className)}>
      {diffTree.children ? (
        diffTree.children.map((child, i) => <DiffNodeView key={i} node={child} />)
      ) : (
        <DiffNodeView node={diffTree} />
      )}
    </div>
  );
};
