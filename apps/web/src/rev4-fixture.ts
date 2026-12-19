import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmProvider } from '@claudio/ui/components/Dialog';
import { ToastProvider } from '@claudio/ui/components/Toast';
import { TooltipProvider } from '@claudio/ui/components/controls/Tooltip';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import i18n from './i18n';
import './lib/theme';
import './styles.css';
import '@claudio/ui/controls.css';
import { TaskCard, TaskRow } from './components/OrchestrationBoard';
import { orch, tasks } from './rev4-data';

void i18n.changeLanguage('es');
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
function row(t) { return h(TaskRow, { key: t.id, orch, task: t }); }
function card(t) { return h(TaskCard, { key: t.id, orch, task: t }); }
