// What the Homerun Derby reads from, and adds to, the page (index.html). The page's inline script
// owns the snapshot hookup (`applyMiniGame`); this game file owns everything else.

interface MiniGamePlayer {
  name: string;
  number: number | null;
  tone: 'light' | 'tan' | 'brown';
  hair: 'brown' | 'blond' | 'black' | 'red';
  batsL: boolean;
  fieldsL: boolean;
}

interface MiniGameTeam {
  key: string;
  teamName: string;
  seasonName: string;
  /** A completed season's team (gold plate and roster cards). */
  past: boolean;
  roster: MiniGamePlayer[];
}

/** Every team the player can bat as: this team + season first, then completed seasons. */
declare let MINI_GAME_TEAMS: MiniGameTeam[];

/** The page's team + season context; the game reads the team's name for its wordmark. */
declare let APP_CONTEXT: { teamName?: string; teamShortName?: string };

interface Window {
  webkitAudioContext?: typeof AudioContext;
  openMiniGame?: () => void;
  closeMiniGame?: () => void;
  mgTogglePause?: () => void;
  mgToggleMute?: () => void;
  /** Set by the page: opens the game on the /play route once the game and its teams are loaded. */
  openMiniGamePlayRoute?: () => void;
}
