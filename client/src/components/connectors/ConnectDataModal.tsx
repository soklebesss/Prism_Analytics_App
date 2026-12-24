import { useEffect, useState } from 'react';
import { Database, FileSpreadsheet, Globe, Sparkles, X } from 'lucide-react';
import type { DatasetDetail } from '@prism/shared';
import { FileUploadForm } from './FileUploadForm';
import { UrlConnectorForm } from './UrlConnectorForm';
import { SqlConnectorForm } from './SqlConnectorForm';
import { CurationUploadForm } from '../curation/CurationUploadForm';

export type ConnectorTab = 'file' | 'url' | 'sql' | 'curate';

interface ConnectDataModalProps {
  open: boolean;
  initialTab: ConnectorTab;
  onClose: () => void;
  onConnected: (dataset: DatasetDetail) => void;
  onOpenSettings?: () => void;
}

export function ConnectDataModal({
  open,
  initialTab,
  onClose,
  onConnected,
  onOpenSettings,
}: ConnectDataModalProps) {
  const [tab, setTab] = useState<ConnectorTab>(initialTab);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  if (!open) return null;

  const tabs: Array<{ id: ConnectorTab; label: string; icon: typeof FileSpreadsheet }> = [
    { id: 'file', label: 'Local File', icon: FileSpreadsheet },
    { id: 'curate', label: 'AI Curate', icon: Sparkles },
    { id: 'url', label: 'URL / Google Sheet', icon: Globe },
    { id: 'sql', label: 'SQL Database', icon: Database },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Connect a Dataset"
        className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
              Connect a Dataset
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Prism will profile your columns and generate smart chart suggestions automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-200 px-6 dark:border-slate-800">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`-mb-px flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium transition ${
                  active
                    ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Form body */}
        <div className="overflow-y-auto px-6 py-5">
          {tab === 'file' && <FileUploadForm onSuccess={onConnected} onCancel={onClose} />}
          {tab === 'curate' && (
            <CurationUploadForm
              onSuccess={onConnected}
              onCancel={onClose}
              onOpenSettings={onOpenSettings}
            />
          )}
          {tab === 'url' && <UrlConnectorForm onSuccess={onConnected} onCancel={onClose} />}
          {tab === 'sql' && <SqlConnectorForm onSuccess={onConnected} onCancel={onClose} />}
        </div>
      </div>
    </div>
  );
}
