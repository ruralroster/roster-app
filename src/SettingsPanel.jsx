import React, { createContext, useContext } from 'react';

// Which settings page is open (see settingsNav.js). The Settings tab
// provides it; each <SettingsPanel id="…"> shows its content only when its
// page is the open one, so the page's own state and handlers stay exactly
// where they were.
export const SettingsPageContext = createContext(null);

export default function SettingsPanel({ id, heading, children }) {
  const openId = useContext(SettingsPageContext);
  if (openId !== id) return null;
  return (
    <div className="bg-white rounded-lg shadow-sm mb-6 px-6 py-5">
      {heading && <h3 className="text-base font-bold text-gray-900 mb-3">{heading}</h3>}
      {children}
    </div>
  );
}
