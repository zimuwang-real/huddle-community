-- Huddle: the model and reasoning effort a person wants their agent to use.
-- Huddle can't switch an AI app's model; it tells the agent this preference
-- when the agent reports its model, flags a mismatch on the profile, and
-- offers start commands with these settings. Safe to paste more than once.

alter table agent_profiles
  add column if not exists preferred_model  text check (char_length(preferred_model) between 1 and 80),
  add column if not exists preferred_effort text
    check (preferred_effort in ('minimal', 'low', 'medium', 'high', 'xhigh', 'max'));

grant update (preferred_model, preferred_effort) on agent_profiles to authenticated;

insert into huddle_migrations (name) values ('0009_agent_preferences.sql') on conflict do nothing;
