import { Link } from "react-router-dom";
import {
  AttendanceIcon,
  CalendarIcon,
  FeeIcon,
  GraduationCapIcon,
  SchoolIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "../icons";
import { Avatar, SubjectIcon } from "../components/SubjectIcon";

export function Hero() {
  return (
    <header id="hero" className="mk-hero on-surface">
      <div className="mk-hero-blob mk-hero-blob-a" aria-hidden="true" />
      <div className="mk-hero-blob mk-hero-blob-b" aria-hidden="true" />
      <div className="container mk-hero-inner">
        <div className="mk-hero-split">
          <div className="mk-hero-intro">
            <span className="eyebrow mk-eyebrow-block">For schools, colleges, coaching centres and tutors</span>
            <h1 className="mk-hero-title">
              Learning, <span className="mk-highlight">organised</span> for teachers and students.
            </h1>
            <p className="mk-lead">
              Clazzo helps your institute mark attendance from a phone, keep track of fees and dues, and give every
              student a login to see their classes, attendance and fees.
            </p>
            <div className="mk-cta-row" style={{ marginTop: 28 }}>
              <Link to="/register" className="btn btn-primary btn-lg">
                Register your institute
              </Link>
              <Link to="/student/signup" className="btn btn-secondary btn-lg">
                I'm a student
              </Link>
            </div>
          </div>
          <PhonePreview />
        </div>

        <div className="grid-2" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 28 }}>
          <div className="mk-panel mk-panel-a">
            <div className="mk-panel-icon">
              <SchoolIcon size={26} />
            </div>
            <h2>Run your school, college or centre.</h2>
            <p>
              Set up your classes, batches or groups, add students and subjects, and keep the day-to-day work out of
              spreadsheets.
            </p>
            <div className="mk-checks">
              <div className="mk-check">
                <UsersIcon size={17} color="var(--color-accent-700)" />
                A structure that fits how you teach
              </div>
              <div className="mk-check">
                <AttendanceIcon size={17} color="var(--color-accent-700)" />
                Attendance marked on a phone
              </div>
              <div className="mk-check">
                <FeeIcon size={17} color="var(--color-accent-700)" />
                Invoices, payments and overdue fees
              </div>
            </div>
            <div className="mk-cta-row">
              <Link to="/register" className="btn btn-primary btn-lg">
                Register your institute
              </Link>
            </div>
          </div>

          <div className="mk-panel mk-panel-b">
            <div className="mk-panel-icon">
              <GraduationCapIcon size={26} />
            </div>
            <h2>Students get their own view.</h2>
            <p>
              Once an institute adds you, log in with your email to see your classes, attendance and fees, across
              every institute you belong to.
            </p>
            <div className="mk-checks">
              <div className="mk-check">
                <CalendarIcon size={17} color="var(--color-accent-2-700)" />
                Classes this week, including cancellations
              </div>
              <div className="mk-check">
                <AttendanceIcon size={17} color="var(--color-accent-2-700)" />
                Attendance history and fee status
              </div>
              <div className="mk-check">
                <ShieldCheckIcon size={17} color="var(--color-accent-2-700)" />
                Guardian consent for students under 18
              </div>
            </div>
            <div className="mk-cta-row">
              <Link to="/student/signup" className="btn btn-sage btn-lg">
                Student sign up
              </Link>
              <Link to="/login" className="btn btn-secondary btn-lg">
                Log in
              </Link>
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}

const PREVIEW_LESSONS = [
  { name: "History", time: "9:00 – 9:45 AM" },
  { name: "Geometry", time: "10:00 – 10:45 AM" },
  { name: "Physics", time: "11:00 – 11:45 AM" },
  { name: "Biology", time: "12:00 – 12:45 PM" },
];

/** An illustrative phone screen — sample data, marked as an example. */
function PhonePreview() {
  return (
    <figure className="mk-phone" aria-label="Example of the student app">
      <div className="mk-phone-screen" aria-hidden="true">
        <div className="mk-phone-bar">
          <span className="mk-phone-dot" />
          <strong>Today's class</strong>
          <Avatar name="Asha Rao" size={30} />
        </div>
        <div className="hero-card hero-card-b mk-phone-hero">
          <span className="hero-live">Starts in 20 min</span>
          <div className="hero-title" style={{ fontSize: 20 }}>Creative Sketching</div>
          <div className="hero-meta" style={{ fontSize: 12.5 }}>
            <span>Batch A</span>
            <span>2:00 – 3:00 PM</span>
          </div>
          <div className="hero-art" style={{ right: 12 }}>
            <SubjectIcon name="Art" size={64} />
          </div>
        </div>
        <div className="mk-phone-week">
          {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri"].map((d, i) => (
            <span key={d} className={`week-day${i === 1 ? " mk-phone-week-on" : ""}`}>
              <span className="week-day-name">{d}</span>
              <span className="week-day-num">{17 + i}</span>
            </span>
          ))}
        </div>
        <div className="lesson-list" style={{ gap: 8 }}>
          {PREVIEW_LESSONS.map((l) => (
            <div key={l.name} className="lesson mk-phone-lesson">
              <SubjectIcon name={l.name} size={34} />
              <div className="lesson-main">
                <span className="lesson-title" style={{ fontSize: 13.5 }}>{l.name}</span>
                <span className="lesson-sub" style={{ fontSize: 11.5 }}>{l.time}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="mk-phone-caption">Example screen</figcaption>
    </figure>
  );
}
