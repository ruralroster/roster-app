import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { visibleSections, findSection } from './settingsNav';

// The Settings tab's front page: every settings page in its group, with a
// search box. Tapping one opens it (onOpen).
export function SettingsHome({ conditions, onOpen }) {
  const [query, setQuery] = useState('');
  const groups = visibleSections(conditions, query);
  return (
    <div>
      <div className="relative mb-5">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search settings (e.g. on call, invite, export)"
          aria-label="Search settings"
          className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg text-sm"
        />
      </div>
      {groups.length === 0 && (
        <p className="text-sm text-gray-500">No settings match “{query}”.</p>
      )}
      {groups.map(group => (
        <div key={group.id} className="mb-5">
          <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2 px-1">{group.title}</h2>
          <div className="bg-white rounded-lg shadow-sm divide-y divide-gray-100 overflow-hidden">
            {group.sections.map(section => (
              <button
                key={section.id}
                onClick={() => onOpen(section.id)}
                className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-gray-50 transition"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-gray-900">{section.title}</span>
                  <span className="block text-xs text-gray-500">{section.description}</span>
                </span>
                <ChevronRight size={18} className="text-gray-400 flex-shrink-0" />
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// The bar above an open settings page: back to the list, the page's group
// and title.
export function SettingsPageHeader({ sectionId, onBack }) {
  const section = findSection(sectionId);
  return (
    <div className="mb-5">
      <button
        onClick={onBack}
        className="inline-flex items-center gap-1 text-sm font-medium text-blue-600 hover:text-blue-800 mb-2"
      >
        <ChevronLeft size={16} /> All settings
      </button>
      {section && (
        <>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{section.groupTitle}</p>
          <h1 className="text-2xl font-bold text-gray-900">{section.title}</h1>
          <p className="text-sm text-gray-600 mt-1">{section.description}</p>
        </>
      )}
    </div>
  );
}
