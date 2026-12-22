import { Children, isValidElement } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link } from 'react-router-dom';
import { slugify } from '../format.js';
import CodeView from './CodeView.jsx';

// Docs are rendered with react-markdown and no HTML plugin: raw HTML in the source is shown as
// text, never injected, and javascript: URLs are dropped by react-markdown's default transform.

const remarkPlugins = [remarkGfm];

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement(node)) return textOf(node.props.children);
  return '';
}

function heading(Tag) {
  return function Heading({ children }) {
    return <Tag id={slugify(textOf(children))}>{children}</Tag>;
  };
}

// Links written for the repository (strategy-api.md, ../examples/hunter.py) point at the site's pages.
function resolveHref(href) {
  if (!href) return href;
  const doc = /^(?:\.{1,2}\/)*(?:docs\/)?([a-z0-9-]+)\.md(#.*)?$/i.exec(href);
  if (doc) return `/docs/${doc[1]}${doc[2] || ''}`;
  const example = /^(?:\.{1,2}\/)*examples\/([A-Za-z0-9_-]+)\.py$/.exec(href);
  if (example) return `/docs/examples/${example[1]}`;
  return href;
}

function MarkdownLink({ href, children }) {
  const target = resolveHref(href);
  // react-markdown blanks URLs it considers unsafe (javascript:, data:, ...): show the text only.
  if (!target) return <span>{children}</span>;
  if (target.startsWith('/') && !target.startsWith('//')) return <Link to={target}>{children}</Link>;
  if (target.startsWith('#')) return <a href={target}>{children}</a>;
  return (
    <a href={target} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

function MarkdownPre({ children }) {
  const child = Children.toArray(children)[0];
  const props = isValidElement(child) ? child.props : {};
  const language = /language-([\w+-]+)/.exec(props.className || '')?.[1];
  const text = textOf(props.children).replace(/\n$/, '');
  if (language === 'python' || language === 'py') {
    return (
      <div className="md-code">
        <CodeView source={text} lineNumbers={false} />
      </div>
    );
  }
  return (
    <pre className="md-pre">
      <code>{text}</code>
    </pre>
  );
}

function MarkdownTable({ children }) {
  return (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  );
}

const components = {
  a: MarkdownLink,
  pre: MarkdownPre,
  table: MarkdownTable,
  h1: heading('h1'),
  h2: heading('h2'),
  h3: heading('h3'),
  h4: heading('h4'),
};

export default function Markdown({ source }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={remarkPlugins} components={components}>
        {source || ''}
      </ReactMarkdown>
    </div>
  );
}
