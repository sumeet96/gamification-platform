'use client';

import React, { useCallback } from 'react';
import {
  ReactFlow,
  MiniMap,
  Controls,
  Background,
  useNodesState,
  useEdgesState,
  addEdge,
  Connection,
  Edge,
  Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import Link from 'next/link';

const initialNodes: Node[] = [
  // Instructor Flow (Indigo/Blue)
  { id: 'inst_login', data: { label: 'Instructor Login' }, position: { x: 100, y: 50 }, type: 'input', style: { backgroundColor: '#4f46e5', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'inst_roster', data: { label: 'Upload Course Roster (Roll Numbers)' }, position: { x: -100, y: 150 }, style: { backgroundColor: '#4f46e5', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'db_roster', data: { label: 'Course Roster DB' }, position: { x: -100, y: 250 }, style: { backgroundColor: '#8b5cf6', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  
  { id: 'inst_upload', data: { label: 'Upload Course Material (PDFs)' }, position: { x: 300, y: 150 }, style: { backgroundColor: '#4f46e5', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'sys_processor', data: { label: 'Neon Serverless AI Function (Content Processor)' }, position: { x: 300, y: 250 }, style: { backgroundColor: '#0ea5e9', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'sys_primitives', data: { label: 'AI Generates Primitives (Terms, Clues, MCQs)' }, position: { x: 300, y: 350 }, style: { backgroundColor: '#0ea5e9', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  
  { id: 'game_conn', data: { label: 'Connections Drafts' }, position: { x: 100, y: 450 }, style: { backgroundColor: '#0ea5e9', color: 'white', borderRadius: 8, padding: 10, width: 150 } },
  { id: 'game_cross', data: { label: 'Crossword Boards' }, position: { x: 300, y: 450 }, style: { backgroundColor: '#0ea5e9', color: 'white', borderRadius: 8, padding: 10, width: 150 } },
  { id: 'game_quiz', data: { label: 'Quiz Content' }, position: { x: 500, y: 450 }, style: { backgroundColor: '#0ea5e9', color: 'white', borderRadius: 8, padding: 10, width: 150 } },
  
  { id: 'inst_approve', data: { label: 'Instructor Review & Approval' }, position: { x: 300, y: 550 }, style: { backgroundColor: '#f59e0b', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'db_live', data: { label: 'Approved Live Content' }, position: { x: 300, y: 650 }, style: { backgroundColor: '#8b5cf6', color: 'white', borderRadius: 8, padding: 10, width: 200 } },

  // Student Flow (Pink)
  { id: 'stu_signup', data: { label: 'Student Signup (Enter Roll Number)' }, position: { x: -400, y: 150 }, type: 'input', style: { backgroundColor: '#ec4899', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'sys_arm', data: { label: 'Experimental Arm Assigned (time-tight/generous)' }, position: { x: -400, y: 350 }, style: { backgroundColor: '#0ea5e9', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'stu_dash', data: { label: 'Gamified Dashboard' }, position: { x: -400, y: 550 }, style: { backgroundColor: '#ec4899', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  
  { id: 'stu_play', data: { label: 'Gameplay Loop (Next Round)' }, position: { x: -400, y: 650 }, style: { backgroundColor: '#ec4899', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
  { id: 'db_events', data: { label: 'Research Dataset (Per-question events)' }, position: { x: -400, y: 750 }, type: 'output', style: { backgroundColor: '#8b5cf6', color: 'white', borderRadius: 8, padding: 10, width: 200 } },
];

const initialEdges: Edge[] = [
  // Instructor
  { id: 'e1', source: 'inst_login', target: 'inst_roster', animated: true, style: { stroke: '#4f46e5', strokeWidth: 2 } },
  { id: 'e2', source: 'inst_roster', target: 'db_roster', label: 'Authorized Roll Numbers', style: { stroke: '#8b5cf6', strokeWidth: 2 } },
  { id: 'e3', source: 'inst_login', target: 'inst_upload', animated: true, style: { stroke: '#4f46e5', strokeWidth: 2 } },
  { id: 'e4', source: 'inst_upload', target: 'sys_processor', style: { stroke: '#0ea5e9', strokeWidth: 2 } },
  { id: 'e5', source: 'sys_processor', target: 'sys_primitives', style: { stroke: '#0ea5e9', strokeWidth: 2 } },
  
  { id: 'e6', source: 'sys_primitives', target: 'game_conn', style: { stroke: '#0ea5e9', strokeWidth: 2 } },
  { id: 'e7', source: 'sys_primitives', target: 'game_cross', style: { stroke: '#0ea5e9', strokeWidth: 2 } },
  { id: 'e8', source: 'sys_primitives', target: 'game_quiz', style: { stroke: '#0ea5e9', strokeWidth: 2 } },
  
  { id: 'e9', source: 'game_conn', target: 'inst_approve', style: { stroke: '#f59e0b', strokeWidth: 2 } },
  { id: 'e10', source: 'game_cross', target: 'inst_approve', style: { stroke: '#f59e0b', strokeWidth: 2 } },
  { id: 'e11', source: 'game_quiz', target: 'inst_approve', style: { stroke: '#f59e0b', strokeWidth: 2 } },
  
  { id: 'e12', source: 'inst_approve', target: 'db_live', label: 'Gates Serving', style: { stroke: '#8b5cf6', strokeWidth: 2 } },
  
  // Student
  { id: 'e13', source: 'stu_signup', target: 'db_roster', label: 'Validates Against', animated: true, style: { stroke: '#ec4899', strokeWidth: 2 } },
  { id: 'e14', source: 'db_roster', target: 'sys_arm', label: 'Match Found', style: { stroke: '#0ea5e9', strokeWidth: 2 } },
  { id: 'e15', source: 'sys_arm', target: 'stu_dash', style: { stroke: '#ec4899', strokeWidth: 2 } },
  
  { id: 'e16', source: 'db_live', target: 'stu_dash', label: 'Serves Tiles', animated: true, style: { stroke: '#8b5cf6', strokeWidth: 2 } },
  
  { id: 'e17', source: 'stu_dash', target: 'stu_play', style: { stroke: '#ec4899', strokeWidth: 2 } },
  { id: 'e18', source: 'stu_play', target: 'db_events', label: 'Event Logging', style: { stroke: '#8b5cf6', strokeWidth: 2 } },
  // Game Loop
  { id: 'e19', source: 'stu_play', target: 'stu_play', type: 'step', label: 'Loop', style: { stroke: '#ec4899', strokeWidth: 2 } },
];

export default function SystemFlowPage() {
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

  const onConnect = useCallback(
    (params: Connection | Edge) => setEdges((eds) => addEdge(params, eds)),
    [setEdges],
  );

  return (
    <div className="flex flex-col h-screen w-full bg-slate-50">
      <header className="p-6 bg-white shadow-sm flex items-center justify-between z-10 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">Platform User Flows</h1>
          <p className="text-slate-500 mt-1 text-sm">Interactive Architecture & Workflow Diagram</p>
        </div>
        <Link href="/" className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-md font-medium transition-colors shadow-sm">
          Back to Dashboard
        </Link>
      </header>
      
      <main className="flex-1 w-full h-full relative" style={{ minHeight: 'calc(100vh - 88px)' }}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          fitView
          attributionPosition="bottom-right"
        >
          <MiniMap nodeStrokeColor="#ccc" nodeColor="#fff" nodeBorderRadius={2} />
          <Controls />
          <Background color="#e2e8f0" gap={16} />
        </ReactFlow>
      </main>
    </div>
  );
}
