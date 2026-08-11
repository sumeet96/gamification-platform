-- Migration 022: add instructors, courses, and course_enrollments tables.
-- This establishes the multi-course management layer and randomizes the experimental arm
-- upon student enrollment, removing the need for 120 single-use invite codes.

-- Instructors: the users who upload content and review questions.
create table if not exists instructors (
  id             text primary key,          -- opaque identifier, 'i_' || encoded random
  email          text not null,
  password_hash  text not null,             -- scrypt output
  name           text not null,
  created_at     timestamptz default now()
);

create unique index if not exists instructors_email_lower_idx on instructors (lower(email));

-- Courses: the cohorts students join via a shared join_code.
create table if not exists courses (
  id             bigserial primary key,
  instructor_id  text not null references instructors(id),
  name           text not null,             -- e.g. "Digital Transformation Fall 2026"
  join_code      text not null,             -- e.g. "XLRI-99X", shared with students
  created_at     timestamptz default now()
);

create unique index if not exists courses_join_code_lower_idx on courses (lower(join_code));

-- Enrollments: maps students to courses and assigns their experimental lever.
create table if not exists course_enrollments (
  student_id       text not null references students(id),
  course_id        bigint not null references courses(id),
  experimental_arm text not null check (experimental_arm in ('time', 'adaptive', 'none')),
  enrolled_at      timestamptz default now(),
  
  primary key (student_id, course_id)
);
