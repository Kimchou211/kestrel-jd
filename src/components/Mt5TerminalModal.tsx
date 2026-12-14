import React, { useState } from 'react';
import { Button, Chip, Input, Modal, Tooltip } from '@heroui/react';
import { Check, Copy, Download, PlugZap, Terminal } from 'lucide-react';
import { MT5_BRIDGE_AGENT_PY } from '../server/mt5BridgeTemplate';
import { apiFetch } from '../lib/api';
import type { TraderSettings } from '../lib/persistence';

export interface Mt5LiveConnectionInfo {
  connected: boolean;
  terminalName?: string;
  terminalBuild?: number;
  error?: string;
}

interface Mt5TerminalModalProps {
  open: boolean;
  settings: TraderSettings;
  connectionInfo: Mt5LiveConnectionInfo;
  onClose: () => void;
  onSaveSettings: (next: TraderSettings) => void;
  onConnectionChange: (info: Mt5LiveConnectionInfo) => void;
}

export const Mt5TerminalModal: React.FC<Mt5TerminalModalProps> = ({
  open,
  settings,
  connectionInfo,
  onClose,
  onSaveSettings,
  onConnectionChange,
}) => {
  const [symbolSuffix, setSymbolSuffix] = useState(settings.mt5SymbolSuffix || '');
  const [connecting, setConnecting] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const bridgeUrl = '/api/mt5-bridge';

  const handleDownloadAgent = () => {
    const blob = new Blob([MT5_BRIDGE_AGENT_PY], { type: 'text/x-python;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mt5_bridge_agent.py';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyCmd = async () => {
    await navigator.clipboard.writeText(
      'pip install MetaTrader5 fastapi uvicorn pandas pydantic python-dotenv\npython mt5_bridge_agent.py'
    );
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 2000);
  };

  const handleConnect = async () => {
    setConnecting(true);
    const nextSettings: TraderSettings = {
      ...settings,
      mt5BridgeUrl: bridgeUrl,
      mt5SymbolSuffix: symbolSuffix.trim(),
    };
    onSaveSettings(nextSettings);

    try {
      const resp = await apiFetch(`${bridgeUrl}/mt5/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.detail || data.error || 'MT5 Terminal refused connection.');
      }
      onConnectionChange({
        connected: true,
        terminalName: data.terminalName,
        terminalBuild: data.terminalBuild,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not reach MT5 Bridge Agent.';
      onConnectionChange({
        connected: false,
        error: `${msg} Ensure the owner’s MT5 terminal and secured bridge agent are running.`,
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = () => {
    onConnectionChange({ connected: false });
  };

  return (
    <Modal>
      <Modal.Backdrop isOpen={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
        <Modal.Container>
          <Modal.Dialog className="max-h-[90vh] w-full max-w-2xl overflow-hidden">
            <Modal.CloseTrigger />
        <Modal.Header className="border-b border-white/[0.08] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Terminal className="h-4 w-4 text-accent" />
            <Modal.Heading>Shared MetaTrader 5 Feed</Modal.Heading>
          </div>
        </Modal.Header>

        <Modal.Body className="max-h-[calc(90vh-9rem)] space-y-6 overflow-y-auto p-6 text-xs">
          {/* Connection Status Banner */}
          <div
            className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 ${
              connectionInfo.connected
                ? 'border-accent/30 bg-accent/[0.07]'
            : 'border-white/[0.08] bg-[#171920]'
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-semibold text-white">
                <span>
                  {connectionInfo.connected
                    ? `Connected: ${connectionInfo.terminalName || 'MetaTrader 5'} (Build ${connectionInfo.terminalBuild || 'Live'})`
                    : 'Shared MT5 Feed Disconnected'}
                </span>
              </div>
              {connectionInfo.connected ? (
                <div className="font-mono text-[11px] text-accent tabular-nums">
                  Live market feed connected · Account details hidden
                </div>
              ) : (
                <div className="text-slate-400">
                  {connectionInfo.error ||
                    'Live market prices come from the owner’s MT5 terminal when its secured bridge is online.'}
                </div>
              )}
            </div>

            {connectionInfo.connected && (
              <Chip size="sm" variant="soft" color="accent">Connected</Chip>
            )}
            {connectionInfo.connected && (
              <Button variant="secondary" size="sm" onPress={handleDisconnect}>
                Disconnect
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4">
            <label className="block space-y-1.5">
              <span className="font-medium text-slate-300">Broker Symbol Suffix (Optional)</span>
              <Input
                fullWidth
                type="text"
                value={symbolSuffix}
                onChange={(e) => setSymbolSuffix(e.target.value)}
                placeholder="e.g. m, .raw, .pro"
                className="font-mono text-xs"
              />
            </label>
          </div>

          {/* Local Windows/VPS Bridge Setup Instructions */}
          <div className="rounded-xl border border-white/[0.08] bg-[#080A0F] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-semibold text-slate-200">Local MT5 Bridge Agent (`mt5_bridge_agent.py`)</div>
              <Button variant="secondary" size="sm" onPress={handleDownloadAgent}>
                <Download className="h-3.5 w-3.5" />
                Download Agent
              </Button>
            </div>
            <p className="text-slate-400 leading-relaxed">
              Run this bridge from the project folder on the owner’s Windows computer beside MT5, so it can load the local `.env`. It reads only the already-open terminal; visitors cannot change its account or executable path. The app hides all account details.
            </p>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-white/[0.08] bg-[#0f1015] px-3 py-2 font-mono text-[11px] text-slate-300">
              <span className="truncate">pip install MetaTrader5 fastapi uvicorn pandas pydantic python-dotenv; then run python mt5_bridge_agent.py</span>
              <Tooltip delay={0}>
                <Button isIconOnly aria-label="Copy bridge command" variant="tertiary" size="sm" onPress={handleCopyCmd}>
                  {copiedCmd ? <Check className="h-3.5 w-3.5 text-accent" /> : <Copy className="h-3.5 w-3.5" />}
                </Button>
                <Tooltip.Content showArrow><Tooltip.Arrow />Copy command</Tooltip.Content>
              </Tooltip>
            </div>
            <p className="text-[11px] leading-relaxed text-amber-200/80">
              Configure <code>MT5_BRIDGE_TOKEN</code> in the owner’s local <code>.env</code> and as a Cloudflare Worker Secret before starting the agent. Never share that token. Cloudflare Access must restrict the Worker to your invited email addresses.
            </p>
          </div>
        </Modal.Body>

        <Modal.Footer className="border-t border-white/[0.08] px-6 py-4">
          <Button variant="secondary" size="sm" onPress={onClose}>
            Close
          </Button>
          <Button size="sm" onPress={handleConnect} isDisabled={connecting} className="desk-cta">
            <PlugZap className="h-3.5 w-3.5" />
            {connecting ? 'Connecting MT5...' : 'Connect Shared MT5'}
          </Button>
        </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
};
