import CodeMirror from '@uiw/react-codemirror';
import { python } from '@codemirror/lang-python';
import { oneDark } from '@codemirror/theme-one-dark';

// A stable array: @uiw/react-codemirror reconfigures the editor whenever this identity changes.
const extensions = [python()];

// Read-only, syntax-highlighted Python.
export default function CodeView({ source, lineNumbers = true, maxHeight }) {
  return (
    <div className="code-view">
      <CodeMirror
        value={source}
        theme={oneDark}
        extensions={extensions}
        editable={false}
        readOnly
        maxHeight={maxHeight}
        basicSetup={{
          lineNumbers,
          foldGutter: false,
          highlightActiveLine: false,
          highlightActiveLineGutter: false,
          autocompletion: false,
          closeBrackets: false,
          tabSize: 4,
        }}
      />
    </div>
  );
}
