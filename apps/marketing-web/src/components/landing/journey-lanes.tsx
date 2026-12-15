import { Icon, type IconName } from "@badabhai/icons";

interface JourneyStep {
  title: string;
  text: string;
}

interface JourneyLane {
  key: "workers" | "employers";
  title: string;
  note: string;
  icon: IconName;
  steps: readonly JourneyStep[];
}

const LANES: readonly JourneyLane[] = [
  {
    key: "workers",
    title: "Workers",
    note: "Free for workers · no resume required",
    icon: "chat-circle-dots",
    steps: [
      {
        title: "Bol kar batao",
        text: "Voice ya chat mein apne kaam ke baare mein batao — no typing required.",
      },
      {
        title: "Profile taiyaar",
        text: "AI us baatcheet se clean, professional profile aur resume banata hai.",
      },
      {
        title: "Sahi kaam pao",
        text: "Companies tabhi reach karti hain jab aap choose karte ho. Workers ke liye hamesha free.",
      },
    ],
  },
  {
    key: "employers",
    title: "Employers",
    note: "Posting a job and seeing who applied is free",
    icon: "buildings",
    steps: [
      {
        title: "Role post karo",
        text: "Post a role and see candidates ranked by real skill and experience match.",
      },
      {
        title: "Matched candidates dekho",
        text: "Every applicant is faceless until you choose to unlock them — you review the work before the person.",
      },
      {
        title: "Unlock karke hire karo",
        text: "Open the phone number of the workers worth a call, with credits.",
      },
    ],
  },
];

/**
 * New journey section — "Teen kadam, kaam shuru". Two lanes (workers and
 * employers), each with three numbered Safety Yellow nodes joined by a line
 * that draws in once on scroll (CSS scroll-driven, motion-safe only; the line
 * is fully drawn by default).
 */
export function JourneyLanes() {
  return (
    <section className="mkt-section mkt-journey" aria-labelledby="journey-title">
      <div className="mkt-container">
        <div className="mkt-section__head mkt-section__head--center">
          <p className="mkt-campaign">Sahi kaam. Sahi banda.</p>
          <h2 className="mkt-section__title" id="journey-title">
            Teen kadam, kaam shuru
          </h2>
          <p className="mkt-section__sub">
            Workers ke liye teen aasan kadam, aur employers ke liye teen — dono ek hi platform par.
          </p>
        </div>

        <div className="mkt-lanes">
          {LANES.map((lane) => (
            <div
              key={lane.key}
              className={`mkt-lane ${lane.key === "workers" ? "mkt-lane--light" : "mkt-lane--ink"}`}
            >
              <div className="mkt-lane__head">
                <span className="mkt-lane__icon">
                  <Icon name={lane.icon} size="md" />
                </span>
                <div className="mkt-lane__heading">
                  <h3 className="mkt-lane__title">{lane.title}</h3>
                  <p className="mkt-lane__note">{lane.note}</p>
                </div>
              </div>
              <ol className="mkt-lane__steps">
                {lane.steps.map((step, index) => (
                  <li key={step.title} className="mkt-lane__step">
                    <span className="mkt-lane__node" aria-hidden="true">
                      {index + 1}
                    </span>
                    <h4 className="mkt-lane__step-title">{step.title}</h4>
                    <p className="mkt-lane__step-text">{step.text}</p>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
