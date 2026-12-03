import { useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, Text } from '../../../../../design-system';

export function ApiCodeBlock({ title, value }: { title: string; value: string }) {
  const [result, setResult] = useState<{ value: string; copied: boolean } | null>(null);
  const requestRef = useRef(0);
  const currentResult = result?.value === value ? result : null;
  const copied = currentResult?.copied === true;
  const copy = async () => {
    const request = ++requestRef.current;
    try {
      await navigator.clipboard.writeText(value);
      if (requestRef.current === request) setResult({ value, copied: true });
    } catch {
      if (requestRef.current === request) setResult({ value, copied: false });
    }
  };
  return (
    <div className="kds-api-code">
      <div className="kds-api-code-header">
        <span>{title}</span>
        <Button variant="ghost" size="sm" onClick={() => void copy()} aria-label={copied ? `Copiado. Copiar ${title} novamente` : `Copiar ${title}`}>
          <span className="kds-api-copy-icon" aria-hidden="true">
            {copied ? <Check size={14} className="kds-api-copy-confirmed" /> : <Copy size={14} />}
          </span>
          {copied ? 'Copiado' : 'Copiar'}
        </Button>
      </div>
      <Text className={currentResult?.copied === false ? 'kds-api-copy-message' : 'sr-only'} role="status">
        {currentResult && (copied ? 'Copiado para a área de transferência.' : 'Selecione o texto abaixo para copiar.')}
      </Text>
      <pre tabIndex={0} aria-label={title}>{value}</pre>
    </div>
  );
}
