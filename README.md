# Fable — AI communication coach

Fable is a working AI product for rehearsing difficult professional conversations before they
happen. A user chooses a scenario and pressure level, speaks or types through the exchange, and
receives specific coaching on what landed, what created friction, and what to try next.

**Live product:** [fable-nu.vercel.app](https://fable-nu.vercel.app)

## Why I built it

Most communication advice arrives after the moment that mattered. Fable creates a safe practice
environment before a performance review, difficult feedback conversation, negotiation, client
challenge, or leadership decision.

The product is designed around a harder AI problem than generating plausible dialogue: keeping a
counterpart consistent, calibrating resistance, producing evidence-based feedback, and avoiding
the agreeable responses that make practice feel good but teach very little.

## Product capabilities

- More than 30 structured workplace scenarios across audit, consulting, career, and leadership
- Three pressure levels with adaptive counterpart behavior
- Custom rehearsal mode for a real conversation the user is preparing to have
- Written and voice interaction
- Post-session coaching, notes, and daily practice
- Free usage allowance plus monthly and annual subscriptions

## Architecture

- Next.js and React interface
- Anthropic models for conversation simulation and coaching
- OpenAI speech services for transcription and text to speech
- Supabase authentication, session storage, and usage controls
- Stripe Checkout, Customer Portal, subscriptions, and verified webhooks
- Vercel hosting and analytics

AI provider keys, Stripe credentials, and the Supabase service role remain in server-side
environment variables. Browser code receives only the public Supabase URL and anonymous key.

## Run locally

```bash
npm install
cp .env.local.example .env.local
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

The example environment file lists the required variable names without credentials. A local setup
needs configured Supabase, Stripe, and model-provider accounts.

## Product boundaries

Fable is a practice and reflection tool. It does not provide legal, employment, mental-health, or
professional advice, and its feedback should be treated as a prompt for judgment rather than an
authoritative assessment.

## Reuse

This repository is public as a portfolio artifact. The scenario library, prompts, product copy,
visual identity, and commercial implementation are not licensed for reuse. Contact
[hello@mubienahsan.com](mailto:hello@mubienahsan.com) with questions.
