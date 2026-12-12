import { BookOpen, FolderOpen, FilePlus2, History, Settings2 } from "lucide-react";
import brandIcon from "../../src-tauri/icons/app-icon.svg";

/**
 * Startup screen.
 *
 * The editor deliberately does not open a project on launch: without an explicit
 * choice it is ambiguous whether the user wants their last document, a new one,
 * or an existing file. This screen asks, and also surfaces whether the LaTeX
 * toolchain is ready before the user starts writing.
 */
export function WelcomeScreen({
  desktop,
  environmentLabel,
  environmentReady,
  environmentTone,
  lastProjectTitle,
  onNewProject,
  onOpenProject,
  onOpenStarter,
  onResumeLast,
  onOpenEnvironment,
}: {
  desktop: boolean;
  environmentLabel: string;
  environmentReady: boolean;
  environmentTone: "ready" | "warning" | "checking" | "unknown";
  /** Title of the locally autosaved document, when one exists. */
  lastProjectTitle: string | null;
  onNewProject: () => void;
  onOpenProject: () => void;
  onOpenStarter: () => void;
  onResumeLast: () => void;
  onOpenEnvironment: () => void;
}) {
  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-brand">
          <img className="brand-mark" src={brandIcon} alt="" />
          <div>
            <h1>D&D模组编辑器</h1>
            <p>D&amp;D Module Studio · 模组编辑器</p>
          </div>
        </div>

        <p className="welcome-lead">
          从一个空白项目开始创作，或打开已有的 <code>.dndproj</code> 项目包。
          编辑器不会自动打开上一次的项目，避免误改旧稿。
        </p>

        <div className="welcome-actions">
          <button type="button" className="welcome-action is-primary" onClick={onNewProject}>
            <FilePlus2 size={18} />
            <span>
              <strong>新建项目</strong>
              <small>选择保存位置后开始编辑</small>
            </span>
          </button>
          <button type="button" className="welcome-action" onClick={onOpenProject}>
            <FolderOpen size={18} />
            <span>
              <strong>打开项目</strong>
              <small>读取 .dndproj 项目包或项目 JSON</small>
            </span>
          </button>
          {lastProjectTitle && (
            <button type="button" className="welcome-action" onClick={onResumeLast}>
              <History size={18} />
              <span>
                <strong>继续上次项目</strong>
                <small>恢复本地自动保存的「{lastProjectTitle}」</small>
              </span>
            </button>
          )}
          <button type="button" className="welcome-action" onClick={onOpenStarter}>
            <BookOpen size={18} />
            <span>
              <strong>打开入门示例</strong>
              <small>内置的最小示例项目，可直接改编</small>
            </span>
          </button>
        </div>

        <div className={`welcome-environment is-${environmentTone}`}>
          <Settings2 size={15} />
          <span>{environmentLabel}</span>
          {!environmentReady && (
            <button type="button" className="welcome-link" onClick={onOpenEnvironment}>
              查看安装说明
            </button>
          )}
        </div>

        {!desktop && (
          <p className="welcome-note">
            当前是浏览器模式：可以编辑与导出项目包，但不会在本机编译 PDF，也不会出现文件选择对话框。
          </p>
        )}
      </div>
    </div>
  );
}
