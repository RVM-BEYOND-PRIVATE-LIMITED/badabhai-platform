/**
 * Original, code-drawn workshop artwork for the landing page.
 *
 * Every visual here is authored in this repository as inline SVG using the brand tokens
 * (Shift Blue, Safety Yellow, Ivory) - no stock photographs, no AI-generated assets and no
 * third-party attribution obligations. When commissioned or owner-generated photography is
 * added later, it can replace these illustrations in the same figure slots.
 */

/** Hero product-theatre poster card: a CNC operator in full safety gear. */
export function HeroOperatorArt() {
  return (
    <svg
      className="mkt-portrait__art"
      viewBox="0 0 160 200"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="Original illustration: a CNC machine operator in a safety helmet, goggles and hi-vis jacket, with a machine control panel behind him."
      focusable="false"
    >
      <defs>
        <linearGradient id="mkt-hero-art-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--navy-700)" />
          <stop offset="1" stopColor="var(--navy-950)" />
        </linearGradient>
        <radialGradient id="mkt-hero-art-glow" cx="0.5" cy="0.38" r="0.55">
          <stop offset="0" stopColor="var(--vermilion-500)" stopOpacity="0.9" />
          <stop offset="1" stopColor="var(--vermilion-500)" stopOpacity="0" />
        </radialGradient>
        <pattern id="mkt-hero-art-dots" width="7" height="7" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="0.75" fill="var(--navy-200)" opacity="0.22" />
        </pattern>
      </defs>

      <rect width="160" height="200" fill="url(#mkt-hero-art-bg)" />
      <rect width="160" height="200" fill="url(#mkt-hero-art-dots)" />
      <circle cx="80" cy="82" r="64" fill="url(#mkt-hero-art-glow)" opacity="0.55" />

      {/* Blueprint arcs and machine control-panel motif behind the operator. */}
      <circle
        cx="80"
        cy="94"
        r="56"
        fill="none"
        stroke="var(--navy-300)"
        strokeOpacity="0.32"
        strokeWidth="0.8"
        strokeDasharray="2.5 4.5"
      />
      <rect
        x="112"
        y="108"
        width="36"
        height="46"
        rx="4"
        fill="var(--navy-900)"
        stroke="var(--navy-400)"
        strokeOpacity="0.4"
        strokeWidth="0.8"
      />
      <rect x="117" y="114" width="26" height="12" rx="2" fill="var(--navy-950)" />
      <path
        d="M120 120 h6 M129 120 h4 M136 120 h3"
        stroke="var(--vermilion-400)"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <g fill="var(--navy-600)" opacity="0.85">
        <rect x="118" y="130" width="6" height="5" rx="1" />
        <rect x="127" y="130" width="6" height="5" rx="1" />
        <rect x="136" y="130" width="6" height="5" rx="1" />
        <rect x="118" y="138" width="6" height="5" rx="1" />
        <rect x="127" y="138" width="6" height="5" rx="1" />
        <rect x="136" y="138" width="6" height="5" rx="1" />
      </g>
      <circle cx="145" cy="147" r="2.2" fill="var(--vermilion-500)" />
      <path
        d="M0 166 H160 M0 138 H160"
        stroke="var(--navy-400)"
        strokeOpacity="0.16"
        strokeWidth="0.6"
      />

      {/* Shoulders and hi-vis work jacket. */}
      <path
        d="M4 200 C7 168 28 148 60 140 L100 140 C132 148 153 168 156 200 Z"
        fill="var(--navy-800)"
      />
      <path d="M20 200 C24 174 38 160 58 154 L54 200 Z" fill="var(--navy-700)" />
      <path d="M140 200 C136 174 122 160 102 154 L106 200 Z" fill="var(--navy-700)" />
      <rect x="24" y="176" width="33" height="7" rx="3.5" fill="var(--vermilion-500)" />
      <rect x="103" y="176" width="33" height="7" rx="3.5" fill="var(--vermilion-500)" />
      <rect x="24" y="187" width="33" height="4" rx="2" fill="var(--navy-200)" opacity="0.75" />
      <rect x="103" y="187" width="33" height="4" rx="2" fill="var(--navy-200)" opacity="0.75" />
      <path
        d="M60 140 L80 160 L100 140"
        fill="none"
        stroke="var(--navy-300)"
        strokeOpacity="0.55"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <rect x="78" y="160" width="4" height="40" rx="2" fill="var(--navy-950)" opacity="0.6" />
      <rect x="91" y="164" width="15" height="11" rx="2" fill="var(--navy-700)" />
      <rect x="93" y="166" width="11" height="2" rx="1" fill="var(--vermilion-400)" />

      {/* Neck, head and ear defenders. */}
      <rect x="67" y="122" width="26" height="24" rx="10" fill="var(--navy-300)" />
      <ellipse cx="56" cy="102" rx="6.5" ry="8" fill="var(--navy-900)" />
      <ellipse cx="104" cy="102" rx="6.5" ry="8" fill="var(--navy-900)" />
      <ellipse cx="56" cy="102" rx="3" ry="4" fill="var(--vermilion-500)" opacity="0.85" />
      <ellipse cx="104" cy="102" rx="3" ry="4" fill="var(--vermilion-500)" opacity="0.85" />
      <path
        d="M56 95 C56 62 104 62 104 95"
        fill="none"
        stroke="var(--navy-950)"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <ellipse cx="80" cy="102" rx="26" ry="30" fill="var(--navy-200)" />
      <ellipse cx="70" cy="106" rx="9" ry="14" fill="var(--navy-100)" opacity="0.65" />

      {/* Goggles with a Safety Yellow reflection. */}
      <rect x="54" y="92" width="22" height="16" rx="7" fill="var(--navy-950)" />
      <rect x="84" y="92" width="22" height="16" rx="7" fill="var(--navy-950)" />
      <rect x="76" y="97" width="8" height="5" rx="2" fill="var(--navy-800)" />
      <rect x="58" y="96" width="14" height="8" rx="4" fill="var(--navy-500)" />
      <rect x="88" y="96" width="14" height="8" rx="4" fill="var(--navy-500)" />
      <path
        d="M62 98.5 L68 103 M91 98.5 L97 103"
        stroke="var(--vermilion-300)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M71 121 Q80 128 89 121"
        fill="none"
        stroke="var(--navy-800)"
        strokeWidth="2.4"
        strokeLinecap="round"
      />

      {/* Safety helmet with ridge, brim and headlamp. */}
      <path d="M50 90 C50 50 110 50 110 90 Z" fill="var(--vermilion-500)" />
      <path d="M57 88 C58 61 74 55 80 55 L80 88 Z" fill="var(--vermilion-400)" opacity="0.55" />
      <path d="M76 56 h8 v28 h-8 Z" fill="var(--vermilion-600)" />
      <rect x="40" y="85" width="80" height="10" rx="5" fill="var(--vermilion-600)" />
      <rect
        x="40"
        y="85"
        width="80"
        height="3"
        rx="1.5"
        fill="var(--vermilion-300)"
        opacity="0.6"
      />
      <rect x="72" y="66" width="16" height="10" rx="3" fill="var(--navy-900)" />
      <rect x="75" y="68.5" width="10" height="5" rx="2" fill="var(--vermilion-200)" />
    </svg>
  );
}

/** Workshop band: welding and metal fabrication on a steel bench. */
export function WelderArt() {
  return (
    <svg
      className="mkt-art-card__svg"
      viewBox="0 0 480 360"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="Original illustration: a welder in a protective helmet and gauntlets welding a steel beam, with bright sparks arcing across the workshop."
      focusable="false"
    >
      <defs>
        <linearGradient id="mkt-weld-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--navy-900)" />
          <stop offset="1" stopColor="var(--navy-950)" />
        </linearGradient>
        <radialGradient id="mkt-weld-glow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="var(--vermilion-200)" stopOpacity="1" />
          <stop offset="0.35" stopColor="var(--vermilion-500)" stopOpacity="0.75" />
          <stop offset="1" stopColor="var(--vermilion-500)" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="mkt-weld-steel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--navy-200)" />
          <stop offset="0.18" stopColor="var(--navy-500)" />
          <stop offset="1" stopColor="var(--navy-900)" />
        </linearGradient>
        <linearGradient id="mkt-weld-bench" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--navy-700)" />
          <stop offset="1" stopColor="var(--navy-950)" />
        </linearGradient>
      </defs>

      <rect width="480" height="360" fill="url(#mkt-weld-bg)" />

      {/* Workshop roof beams and wall panel seams. */}
      <path d="M0 46 L480 28 L480 46 L0 64 Z" fill="var(--navy-800)" />
      <path d="M0 96 L480 74" stroke="var(--navy-600)" strokeWidth="3" opacity="0.5" />
      <path
        d="M58 0 V360 M130 0 V360 M420 0 V360 M480 150 H0"
        stroke="var(--navy-700)"
        strokeWidth="1.2"
        opacity="0.45"
      />
      <g fill="var(--navy-400)" opacity="0.45">
        <circle cx="24" cy="55" r="2.5" />
        <circle cx="90" cy="52" r="2.5" />
        <circle cx="160" cy="49" r="2.5" />
        <circle cx="330" cy="41" r="2.5" />
        <circle cx="450" cy="35" r="2.5" />
      </g>

      {/* Hanging work lamp. */}
      <path d="M372 0 V52" stroke="var(--navy-400)" strokeWidth="2" />
      <path d="M352 66 L372 48 L392 66 Z" fill="var(--navy-700)" />
      <ellipse cx="372" cy="66" rx="20" ry="4" fill="var(--vermilion-500)" opacity="0.8" />
      <path d="M352 72 L392 72 L338 210 L286 180 Z" fill="var(--vermilion-200)" opacity="0.07" />

      {/* Steel table and the beam being welded. */}
      <polygon points="0,268 480,246 480,360 0,360" fill="url(#mkt-weld-bench)" />
      <polygon points="0,256 480,228 480,258 0,288" fill="var(--navy-700)" />
      <path d="M0 256 L480 228" stroke="var(--navy-300)" strokeOpacity="0.45" strokeWidth="2" />
      <polygon points="176,226 456,214 456,238 176,252" fill="url(#mkt-weld-steel)" />
      <path
        d="M176 226 L456 214"
        stroke="var(--navy-100)"
        strokeOpacity="0.75"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M206 248 V316 M306 242 V312 M406 236 V306"
        stroke="var(--navy-800)"
        strokeWidth="5"
        opacity="0.8"
      />
      <path
        d="M188 276 H470 M188 300 H470"
        stroke="var(--navy-600)"
        strokeWidth="1.2"
        opacity="0.35"
      />

      {/* Welder body, arm, gauntlet and torch. */}
      <path
        d="M20 360 C22 292 46 246 96 226 L144 232 C174 256 186 304 188 360 Z"
        fill="var(--navy-800)"
      />
      <path
        d="M66 236 C86 224 112 220 140 230 L132 264 C106 256 86 260 66 276 Z"
        fill="var(--navy-700)"
      />
      <rect x="42" y="282" width="86" height="12" rx="6" fill="var(--vermilion-500)" />
      <path
        d="M104 262 C134 262 164 248 202 234"
        fill="none"
        stroke="var(--navy-700)"
        strokeWidth="30"
        strokeLinecap="round"
      />
      <path
        d="M112 252 C138 246 162 232 190 222"
        fill="none"
        stroke="var(--navy-500)"
        strokeWidth="5"
        strokeLinecap="round"
        opacity="0.6"
      />
      <path
        d="M196 208 L232 218 L230 246 L194 236 Z"
        fill="var(--vermilion-600)"
        stroke="var(--vermilion-300)"
        strokeWidth="2"
      />
      <path
        d="M214 214 L216 240 M224 217 L226 244"
        stroke="var(--vermilion-400)"
        strokeWidth="2"
        opacity="0.7"
      />
      <path d="M226 224 L262 220 L266 232 L230 236 Z" fill="var(--navy-200)" />
      <path d="M262 224 L278 226 L278 232 L263 231 Z" fill="var(--navy-700)" />
      <path
        d="M196 238 C176 282 160 314 120 344"
        fill="none"
        stroke="var(--navy-950)"
        strokeWidth="5"
        strokeLinecap="round"
      />
      <path
        d="M198 240 C180 284 162 314 122 346"
        fill="none"
        stroke="var(--navy-500)"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.6"
      />

      {/* Helmet: dark shell, tinted visor with glowing reflection. */}
      <path
        d="M58 122 C58 74 132 68 146 118 L148 176 C124 196 80 194 56 174 Z"
        fill="var(--navy-700)"
      />
      <path
        d="M72 104 C82 82 118 82 132 104 L134 136 C118 148 82 148 68 136 Z"
        fill="var(--navy-950)"
      />
      <path d="M88 112 L126 108 L128 122 L86 128 Z" fill="var(--vermilion-500)" opacity="0.55" />
      <path
        d="M84 96 C100 86 118 88 130 98"
        fill="none"
        stroke="var(--vermilion-400)"
        strokeWidth="3"
        strokeLinecap="round"
        opacity="0.75"
      />
      <path d="M56 136 C42 146 40 170 52 188 L62 176 Z" fill="var(--navy-900)" />

      {/* Arc flash and sparks. */}
      <circle cx="280" cy="226" r="120" fill="url(#mkt-weld-glow)" opacity="0.75" />
      <circle cx="280" cy="226" r="34" fill="var(--vermilion-200)" opacity="0.4" />
      <circle cx="280" cy="226" r="18" fill="var(--vermilion-100)" />
      <circle cx="280" cy="226" r="8" fill="var(--surface-card)" />
      <g stroke="var(--vermilion-400)" strokeWidth="2.4" strokeLinecap="round" opacity="0.95">
        <path d="M280 200 L280 176" />
        <path d="M290 202 L304 186" />
        <path d="M302 210 L326 202" />
        <path d="M306 222 L334 225" />
        <path d="M302 238 L330 250" />
        <path d="M290 250 L302 272" />
        <path d="M280 252 L276 282" />
        <path d="M268 248 L246 268" />
        <path d="M258 236 L230 242" />
        <path d="M256 216 L230 206" />
        <path d="M268 206 L250 186" />
      </g>
      <g stroke="var(--vermilion-100)" strokeWidth="1.6" strokeLinecap="round" opacity="0.9">
        <path d="M316 204 L342 192" />
        <path d="M320 232 L350 234" />
        <path d="M312 254 L338 276" />
        <path d="M286 266 L294 296" />
        <path d="M264 262 L238 284" />
        <path d="M246 222 L214 218" />
        <path d="M256 198 L236 178" />
        <path d="M292 192 L306 172" />
      </g>
      <g fill="var(--vermilion-300)">
        <circle cx="352" cy="212" r="2.6" />
        <circle cx="366" cy="238" r="2" />
        <circle cx="344" cy="258" r="2.2" />
        <circle cx="318" cy="292" r="2.4" />
        <circle cx="270" cy="304" r="1.8" />
        <circle cx="226" cy="288" r="2.2" />
        <circle cx="208" cy="244" r="2" />
        <circle cx="222" cy="194" r="2.4" />
        <circle cx="334" cy="178" r="2" />
        <circle cx="384" cy="222" r="1.8" />
        <circle cx="392" cy="196" r="1.6" />
        <circle cx="300" cy="158" r="1.8" />
      </g>
      <g fill="var(--vermilion-100)" opacity="0.8">
        <circle cx="282" cy="218" r="1.5" />
        <circle cx="292" cy="228" r="1.4" />
        <circle cx="274" cy="234" r="1.3" />
        <circle cx="268" cy="220" r="1.2" />
      </g>
    </svg>
  );
}

/** Workshop band: an Indian manufacturing floor with CNC machines and an overhead crane. */
export function FactoryFloorArt() {
  return (
    <svg
      className="mkt-art-card__svg"
      viewBox="0 0 480 360"
      preserveAspectRatio="xMidYMid slice"
      role="img"
      aria-label="Original illustration: a bright Indian manufacturing floor with rows of CNC machines, a Safety Yellow overhead crane and workers on a marked walkway."
      focusable="false"
    >
      <defs>
        <linearGradient id="mkt-factory-ceiling" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--navy-900)" />
          <stop offset="1" stopColor="var(--navy-700)" />
        </linearGradient>
        <linearGradient id="mkt-factory-floor" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--navy-600)" />
          <stop offset="1" stopColor="var(--navy-900)" />
        </linearGradient>
        <linearGradient id="mkt-factory-window" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--surface-card)" />
          <stop offset="1" stopColor="var(--vermilion-200)" />
        </linearGradient>
        <linearGradient id="mkt-factory-machine" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--navy-100)" />
          <stop offset="1" stopColor="var(--navy-300)" />
        </linearGradient>
      </defs>

      <rect width="480" height="360" fill="url(#mkt-factory-ceiling)" />

      {/* Roof trusses converging on the far wall. */}
      <g stroke="var(--navy-400)" strokeOpacity="0.4" strokeWidth="2">
        <path d="M0 28 L152 128" />
        <path d="M480 14 L328 128" />
        <path d="M120 0 L196 128" />
        <path d="M360 0 L284 128" />
      </g>
      <path d="M0 66 L480 46" stroke="var(--navy-500)" strokeWidth="7" opacity="0.55" />
      <path d="M0 88 L480 72" stroke="var(--navy-600)" strokeWidth="2" opacity="0.6" />

      {/* Far wall with daylight windows and light spill. */}
      <rect x="150" y="118" width="180" height="92" fill="var(--navy-800)" />
      <g fill="url(#mkt-factory-window)">
        <rect x="166" y="132" width="26" height="42" rx="2" />
        <rect x="202" y="132" width="26" height="42" rx="2" />
        <rect x="238" y="132" width="26" height="42" rx="2" />
        <rect x="274" y="132" width="26" height="42" rx="2" />
      </g>
      <g stroke="var(--navy-800)" strokeWidth="2" opacity="0.55">
        <path d="M179 132 V174 M215 132 V174 M251 132 V174 M287 132 V174" />
        <path d="M166 153 H300" />
      </g>
      <polygon points="166,174 204,174 120,300 30,300" fill="var(--vermilion-100)" opacity="0.06" />
      <polygon
        points="238,174 276,174 300,300 220,300"
        fill="var(--vermilion-100)"
        opacity="0.05"
      />
      <rect x="150" y="196" width="180" height="18" fill="var(--navy-900)" />

      {/* Floor and yellow walkway lines. */}
      <polygon points="0,360 480,360 330,214 150,214" fill="url(#mkt-factory-floor)" />
      <polygon points="164,360 316,360 256,214 224,214" fill="var(--navy-800)" opacity="0.85" />
      <path d="M164 360 L224 214 M316 360 L256 214" stroke="var(--vermilion-500)" strokeWidth="7" />
      <path d="M188 360 L232 214 M292 360 L248 214" stroke="var(--navy-200)" strokeOpacity="0.5" />
      <g stroke="var(--navy-400)" strokeOpacity="0.25" strokeWidth="1">
        <path d="M0 300 H480 M0 334 H480 M70 270 H410 M120 242 H360" />
      </g>

      {/* Overhead Safety Yellow crane girder with trolley and hook. */}
      <rect x="0" y="46" width="480" height="17" fill="var(--vermilion-500)" />
      <rect x="0" y="46" width="480" height="4" fill="var(--vermilion-300)" opacity="0.8" />
      <rect x="0" y="60" width="480" height="3" fill="var(--vermilion-700)" opacity="0.65" />
      <g fill="var(--navy-900)" opacity="0.55">
        <polygon points="38,63 52,63 42,52 28,52" />
        <polygon points="118,63 132,63 122,52 108,52" />
        <polygon points="318,63 332,63 322,52 308,52" />
        <polygon points="398,63 412,63 402,52 388,52" />
      </g>
      <rect x="316" y="40" width="38" height="26" rx="3" fill="var(--vermilion-600)" />
      <rect x="322" y="46" width="26" height="7" rx="2" fill="var(--navy-900)" />
      <circle cx="335" cy="66" r="5" fill="var(--navy-950)" />
      <path d="M335 70 V128" stroke="var(--navy-200)" strokeWidth="2" />
      <path
        d="M335 128 C335 142 322 142 322 132"
        fill="none"
        stroke="var(--vermilion-400)"
        strokeWidth="4"
        strokeLinecap="round"
      />

      {/* Left row of CNC machines, receding toward the far wall. */}
      <g>
        {/* machine 3 (back) */}
        <rect x="128" y="186" width="52" height="42" rx="3" fill="var(--navy-200)" />
        <polygon points="128,186 146,176 198,176 180,186" fill="var(--navy-100)" />
        <rect x="136" y="194" width="26" height="17" rx="2" fill="var(--navy-900)" />
        <rect x="140" y="197" width="12" height="10" rx="1" fill="var(--navy-500)" opacity="0.8" />
        <circle cx="172" cy="192" r="2.2" fill="var(--vermilion-500)" />
        {/* machine 2 (mid) */}
        <rect x="58" y="208" width="92" height="68" rx="4" fill="var(--navy-100)" />
        <polygon points="58,208 84,192 176,192 150,208" fill="var(--surface-card)" />
        <rect x="70" y="220" width="46" height="32" rx="3" fill="var(--navy-900)" />
        <rect x="75" y="225" width="22" height="20" rx="2" fill="var(--navy-500)" opacity="0.75" />
        <path d="M80 240 H96" stroke="var(--navy-100)" strokeWidth="2" opacity="0.7" />
        <circle cx="130" cy="226" r="3" fill="var(--vermilion-500)" />
        <circle cx="139" cy="226" r="3" fill="var(--navy-500)" />
        <rect x="126" y="236" width="16" height="12" rx="2" fill="var(--navy-800)" />
        {/* machine 1 (front) */}
        <rect x="-20" y="250" width="168" height="96" rx="5" fill="url(#mkt-factory-machine)" />
        <polygon points="-20,250 20,226 148,226 108,250" fill="var(--surface-card)" />
        <rect x="4" y="266" width="74" height="50" rx="4" fill="var(--navy-900)" />
        <rect x="10" y="272" width="36" height="32" rx="2" fill="var(--navy-600)" opacity="0.85" />
        <path
          d="M12 286 H44 M12 296 H36 M56 282 V304"
          stroke="var(--navy-200)"
          strokeWidth="2"
          opacity="0.7"
        />
        <rect x="92" y="274" width="32" height="22" rx="3" fill="var(--navy-800)" />
        <rect x="96" y="278" width="18" height="6" rx="1" fill="var(--vermilion-500)" />
        <circle cx="110" cy="292" r="3" fill="var(--vermilion-400)" />
        <rect x="90" y="306" width="36" height="8" rx="2" fill="var(--navy-700)" />
      </g>

      {/* Right side: machine line, steel bar rack and two workers. */}
      <g>
        <rect x="330" y="188" width="78" height="54" rx="4" fill="var(--navy-200)" />
        <polygon points="330,188 354,172 432,172 408,188" fill="var(--navy-100)" />
        <rect x="342" y="200" width="38" height="26" rx="3" fill="var(--navy-900)" />
        <rect x="347" y="204" width="16" height="17" rx="2" fill="var(--navy-500)" opacity="0.8" />
        <circle cx="392" cy="198" r="2.6" fill="var(--vermilion-500)" />
        <path d="M330 230 L408 230 L404 244 L326 244 Z" fill="var(--navy-700)" />

        {/* Steel bar stock on a rack, lower right foreground. */}
        <path d="M372 290 L480 266 L480 360 L400 360 Z" fill="var(--navy-900)" />
        <g stroke="var(--navy-200)" strokeWidth="5" strokeLinecap="round" opacity="0.8">
          <path d="M392 304 L480 282" />
          <path d="M398 318 L480 298" />
          <path d="M404 334 L480 316" />
          <path d="M414 350 L480 334" />
        </g>
        <g stroke="var(--navy-600)" strokeWidth="5" strokeLinecap="round" opacity="0.8">
          <path d="M402 298 L480 278" />
          <path d="M410 314 L480 296" />
          <path d="M420 330 L480 314" />
        </g>
        <path d="M370 286 V360 M406 300 V360" stroke="var(--navy-700)" strokeWidth="6" />

        {/* Worker at a machine. */}
        <g>
          <circle cx="312" cy="250" r="7" fill="var(--navy-200)" />
          <path d="M305 248 C305 238 319 238 319 248 Z" fill="var(--vermilion-500)" />
          <path
            d="M300 280 C300 264 305 258 312 258 C319 258 324 264 324 280 Z"
            fill="var(--navy-700)"
          />
          <rect x="303" y="265" width="18" height="8" rx="2" fill="var(--vermilion-500)" />
          <path
            d="M304 280 V302 M320 280 V302"
            stroke="var(--navy-900)"
            strokeWidth="5"
            strokeLinecap="round"
          />
        </g>
        {/* Second worker further down the aisle. */}
        <g opacity="0.9">
          <circle cx="286" cy="232" r="5" fill="var(--navy-200)" />
          <path d="M281 230 C281 222 291 222 291 230 Z" fill="var(--vermilion-500)" />
          <path
            d="M277 256 C278 243 281 238 286 238 C291 238 295 243 295 256 Z"
            fill="var(--navy-600)"
          />
          <rect x="280" y="243" width="12" height="6" rx="2" fill="var(--vermilion-400)" />
        </g>
      </g>

      {/* Foreground safety bollard. */}
      <rect x="446" y="292" width="10" height="54" rx="4" fill="var(--vermilion-500)" />
      <rect x="446" y="306" width="10" height="7" fill="var(--navy-900)" opacity="0.65" />
      <rect x="446" y="326" width="10" height="7" fill="var(--navy-900)" opacity="0.65" />
      <ellipse cx="451" cy="348" rx="16" ry="4" fill="var(--navy-950)" opacity="0.5" />
    </svg>
  );
}

/** Framed workshop illustration with its visible caption (no third-party credit needed). */
export function WorkshopArtFigure({
  art,
  caption,
}: {
  art: "welder" | "factory";
  caption: string;
}) {
  return (
    <figure className="mkt-art-card">
      <div className="mkt-art-card__frame">
        {art === "welder" ? <WelderArt /> : <FactoryFloorArt />}
      </div>
      <figcaption className="mkt-art-card__caption">{caption}</figcaption>
    </figure>
  );
}
