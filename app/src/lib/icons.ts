import { IconArrowsDiagonal, IconLayoutKanban } from "@tabler/icons-react";
import {
  Bell,
  BookOpen,
  Bot,
  Brain,
  Building2,
  Cable,
  Calendar,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsUpDown,
  Database,
  File,
  FileCheck2,
  Folder,
  FolderOpen,
  FolderPlus,
  Globe,
  GraduationCap,
  Hand,
  Hash,
  House,
  Layers,
  Library,
  ListChecks,
  ListFilter,
  LogIn,
  LogOut,
  Menu,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Repeat,
  Search,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Target,
  Terminal,
  Trash2,
  UsersRound,
  X,
} from "lucide-react";
import type { ComponentType, SVGProps } from "react";
import { createElement } from "react";
import { IconClockCycle } from "@/components/icons/clock-cycle";
import { IconTaskBoard } from "@/components/icons/task-board";
import { cn } from "@/lib/utils";

/**
 * What every icon in the app is: a component that takes a `size`, a `stroke` weight and a
 * `className`. The app's `Icon` and every navigation entry speak this shape, so the library behind
 * it is a line in this file and not a type in two hundred.
 */
export type AppIconProps = Omit<
  SVGProps<SVGSVGElement>,
  "ref" | "stroke" | "children"
> & { size?: number | string; stroke?: number | string };
export type AppIcon = ComponentType<AppIconProps>;

/** The one stroke weight, the same as `--icon-stroke` in styles.css. */
const STROKE = 1.25;

/**
 * Lucide draws with `strokeWidth`, the app speaks `stroke`. The `app-icon` class is what the
 * stylesheet and the shell's row rules select on, whichever library draws the glyph.
 */
function lucide(
  Glyph: ComponentType<
    Omit<SVGProps<SVGSVGElement>, "ref"> & {
      size?: number | string;
      strokeWidth?: number | string;
    }
  >,
  name: string,
): AppIcon {
  const Adapted: AppIcon = ({ stroke = STROKE, className, ...props }) =>
    createElement(Glyph, {
      "aria-hidden": true,
      ...props,
      className: cn("app-icon shrink-0", className),
      strokeWidth: stroke,
    });
  Adapted.displayName = name;
  return Adapted;
}

/**
 * Tabler draws with `stroke`, the same name the app uses, so it needs no rename. It is here so a
 * Tabler glyph gets the same class and default weight as a Lucide one in the same list.
 */
function tabler(
  Glyph: ComponentType<{
    className?: string;
    size?: number | string;
    stroke?: number | string;
  }>,
  name: string,
): AppIcon {
  const Adapted: AppIcon = ({ stroke = STROKE, className, ...props }) =>
    createElement(Glyph, {
      "aria-hidden": true,
      ...props,
      className: cn("app-icon shrink-0", className),
      stroke,
    });
  Adapted.displayName = name;
  return Adapted;
}

/**
 * The app's icons, by what they mean rather than by the library's name for them.
 *
 * One place to change a metaphor, and one place to see which library draws it. Every one is Lucide
 * (ISC), the set OpenMausBot (Apache-2.0) draws its sidebar with. The names here are the
 * interface's, not the vendor's.
 */
export const icons = {
  navigation: {
    bots: lucide(UsersRound, "BotsIcon"),
    // At the CEO's request (13/11): a board with columns and checks for Tasks (drawn; no Tabler board has checks).
    tasks: tabler(IconTaskBoard, "TasksIcon"),
    // The CEO's reference (13/11): a clock with two arrows turning around it.
    routines: tabler(IconClockCycle, "RoutinesIcon"),
    /* Skills read as a book of step-by-step instructions; Knowledge as what the team learned
     * (graduation cap). Swapped at the CEO's request, 13/11. */
    skills: lucide(BookOpen, "SkillsIcon"),
    knowledge: lucide(GraduationCap, "KnowledgeIcon"),
    connections: lucide(Plug, "ConnectionsIcon"),
    phone: lucide(Smartphone, "PhoneIcon"),
    projects: lucide(FolderOpen, "ProjectsIcon"),
    admin: lucide(ShieldCheck, "AdminIcon"),
    settings: lucide(Settings, "SettingsIcon"),
  },
  /**
   * The workspace sidebar of the UI-V2 shell (#300): the places its list names that have no icon of
   * their own elsewhere. Goals, Surfaces and Collections have no page yet; the sidebar says so.
   */
  workspace: {
    home: lucide(House, "WorkspaceHomeIcon"),
    calendar: lucide(Calendar, "CalendarIcon"),
    notifications: lucide(Bell, "NotificationsIcon"),
    newSpace: lucide(FolderPlus, "NewSpaceIcon"),
    sectionOpen: lucide(ChevronDown, "SectionOpenIcon"),
    filter: lucide(ListFilter, "FilterIcon"),
    tasks: lucide(FileCheck2, "WorkspaceTasksIcon"),
    routines: lucide(Repeat, "WorkspaceRoutinesIcon"),
    folder: lucide(Folder, "FolderIcon"),
    connections: lucide(Cable, "WorkspaceConnectionsIcon"),
    // Figma casca 138:212393 (CEO 06/12): Projects is a kanban board, Library keeps the folder.
    projects: tabler(IconLayoutKanban, "WorkspaceProjectsIcon"),
    goals: lucide(Target, "GoalsIcon"),
    surfaces: lucide(Layers, "SurfacesIcon"),
    business: lucide(Building2, "BusinessIcon"),
    collections: lucide(Database, "CollectionsIcon"),
    channels: lucide(Hash, "ChannelsIcon"),
    taskChats: lucide(ListChecks, "TaskChatsIcon"),
    team: lucide(UsersRound, "TeamIcon"),
    switcher: lucide(ChevronsUpDown, "SwitcherIcon"),
    light: lucide(Sun, "LightThemeIcon"),
    dark: lucide(Moon, "DarkThemeIcon"),
  },
  sidebar: {
    chats: lucide(MessageSquare, "ChatsIcon"),
    memories: lucide(Library, "MemoriesIcon"),
    collapse: lucide(PanelLeftClose, "CollapseIcon"),
    // Figma "Botão · Foco" (241:410807): Tabler arrows-diagonal.
    focus: tabler(IconArrowsDiagonal, "FocusIcon"),
    expand: lucide(PanelLeftOpen, "ExpandIcon"),
    menu: lucide(Menu, "MenuIcon"),
  },
  computer: {
    screen: lucide(Monitor, "ScreenIcon"),
    browser: lucide(Globe, "BrowserIcon"),
    terminal: lucide(Terminal, "TerminalIcon"),
    files: lucide(FolderOpen, "FilesIcon"),
    file: lucide(File, "FileIcon"),
    model: lucide(Brain, "ModelIcon"),
    panel: lucide(PanelRight, "PaneIcon"),
    activity: lucide(ListChecks, "ActivityIcon"),
    agent: lucide(Bot, "AgentIcon"),
  },
  approval: {
    needsYou: lucide(Hand, "NeedsYouIcon"),
    allow: lucide(Check, "AllowIcon"),
    deny: lucide(X, "DenyIcon"),
  },
  action: {
    new: lucide(Plus, "NewIcon"),
    newChat: lucide(MessageSquarePlus, "NewChatIcon"),
    newBot: lucide(Bot, "NewBotIcon"),
    newProject: lucide(FolderPlus, "NewProjectIcon"),
    search: lucide(Search, "SearchIcon"),
    more: lucide(MoreHorizontal, "MoreIcon"),
    expand: lucide(ChevronRight, "ExpandRowIcon"),
    back: lucide(ChevronLeft, "BackIcon"),
    close: lucide(X, "CloseIcon"),
    rename: lucide(Pencil, "RenameIcon"),
    pin: lucide(Pin, "PinIcon"),
    unpin: lucide(PinOff, "UnpinIcon"),
    remove: lucide(Trash2, "RemoveIcon"),
    signOut: lucide(LogOut, "SignOutIcon"),
    signIn: lucide(LogIn, "SignInIcon"),
    pause: lucide(Pause, "PauseIcon"),
    resume: lucide(Play, "ResumeIcon"),
    retry: lucide(RefreshCw, "RetryIcon"),
    markRead: lucide(CheckCheck, "MarkReadIcon"),
    /** The mark on a Bot's main conversation: the one that always comes back to the same place. */
    main: lucide(RefreshCw, "MainConversationIcon"),
  },
} as const;
