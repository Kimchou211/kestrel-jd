import React, { useState } from 'react';
import { Button, Chip, Modal } from '@heroui/react';
import { Activity, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';

export interface CtraderFeedStatus {
  connected: boolean;
  provider?: string;
  environment?: string;
  error?: string;
}

interface CtraderFeedModalProps {
  open: boolean;
  status: CtraderFeedStatus;
  onClose: () => void;
  onStatusChange: (status: CtraderFeedStatus) => void;
}

export const CtraderFeedModal: React.FC<CtraderFeedModalProps> = ({
  open,
  status,
  onClose,
  onStatusChange,
}) => {
  const [checking, setChecking] = useState(false);

  const checkConnection = async () => {
    setChecking(true);
    try {
      const response = await apiFetch('/api/ctrader/status');
      const next = await response.json() as CtraderFeedStatus;
      if (!response.ok || !next.connected) {
        throw new Error(next.error || 'cTrader Open API is unavailable.');
      }
      onStatusChange(next);
    } catch (error) {
      onStatusChange({
        connected: false,
        error: error instanceof Error ? error.message : 'Could not verify cTrader connection.',
      });
    } finally {
      setChecking(false);
    }
  };

  return (
    <Modal>
      <Modal.Backdrop isOpen={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
        <Modal.Container>
          <Modal.Dialog className="w-full max-w-xl">
            <Modal.CloseTrigger />
            <Modal.Header className="border-b border-white/[0.08] px-6 py-4">
              <div className="flex items-center gap-2.5">
                <Activity className="h-4 w-4 text-accent" />
                <Modal.Heading>cTrader Open API Market Feed</Modal.Heading>
              </div>
            </Modal.Header>
            <Modal.Body className="space-y-5 p-6 text-xs">
              <div className={`flex items-center justify-between gap-4 rounded-xl border p-4 ${
                status.connected ? 'border-accent/30 bg-accent/[0.07]' : 'border-white/[0.08] bg-[#171920]'
              }`}>
                <div className="space-y-1">
                  <div className="font-semibold text-white">
                    {status.connected ? 'Market feed connected' : 'Market feed unavailable'}
                  </div>
                  <div className="text-slate-400">
                    {status.connected
                      ? `${status.provider || 'cTrader Open API'} · ${status.environment || 'Account authorized'}`
                      : status.error || 'Check the Cloudflare Worker cTrader configuration.'}
                  </div>
                </div>
                <Chip size="sm" variant="soft" color={status.connected ? 'success' : 'default'}>
                  {status.connected ? 'Connected' : 'Offline'}
                </Chip>
              </div>

              <div className="space-y-2 leading-relaxed text-slate-300">
                <p>
                  Website sign-in remains unchanged. This feed is read from the owner-authorized
                  cTrader account through the Cloudflare Worker; the laptop and MT5 bridge are not
                  needed for the hosted website.
                </p>
                <p>
                  Configure the cTrader application credentials and account tokens as Cloudflare
                  Worker secrets. Use read-only account authorization for market data. Never paste
                  credentials into this page or share them with other users.
                </p>
              </div>
            </Modal.Body>
            <Modal.Footer className="border-t border-white/[0.08] px-6 py-4">
              <Button variant="secondary" size="sm" onPress={onClose}>Close</Button>
              <Button size="sm" onPress={checkConnection} isDisabled={checking} className="desk-cta">
                <RefreshCw className="h-3.5 w-3.5" />
                {checking ? 'Checking...' : 'Check connection'}
              </Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
};
