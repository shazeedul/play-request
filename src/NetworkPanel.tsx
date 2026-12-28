import { useState } from "react";
import { host } from "./host";
import { loadNetwork, saveNetwork, type Network } from "./network";

const FIELDS: { key: keyof Network; label: string; placeholder: string }[] = [
  { key: "proxy", label: "Proxy", placeholder: "http://127.0.0.1:8888 or socks5h://host:1080" },
  { key: "noProxy", label: "Reach these directly", placeholder: "localhost,127.0.0.1,.internal" },
  { key: "caFile", label: "CA certificate file (PEM)", placeholder: "C:\\certs\\company-ca.pem" },
  { key: "certFile", label: "Client certificate file (PEM)", placeholder: "C:\\certs\\client.pem" },
  { key: "keyFile", label: "Client key file (PEM, no passphrase)", placeholder: "C:\\certs\\client.key" },
];

/** The proxy and certificates of this computer, used by every send that goes through the engine. */
export function NetworkPanel({ onClose }: { onClose: () => void }) {
  const [network, setNetwork] = useState(loadNetwork);
  return (
    <section className="runner network" aria-label="Proxy and certificates">
      <div className="row">
        <h2>Proxy and certificates</h2>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
      {host.platform.engine ? (
        <>
          <p>Used by every request, on this computer only. Nothing here is saved in a collection. Leave a field empty to not use it.</p>
          {FIELDS.map((f) => (
            <label key={f.key}>
              {f.label}
              <input
                value={network[f.key]}
                placeholder={f.placeholder}
                spellCheck={false}
                onChange={(e) => {
                  const next = { ...network, [f.key]: e.target.value };
                  setNetwork(next);
                  saveNetwork(next);
                }}
              />
            </label>
          ))}
          <p>A proxy password written in the address is stored as plain text in this app's data.</p>
        </>
      ) : (
        <p>Your browser sends the requests, so it uses your system's proxy and certificates. Connect the local agent to set them here.</p>
      )}
    </section>
  );
}
