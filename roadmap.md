# Roadmap

- [x] Guardian profile consent, editing, version history, and outdated-data flag
- [x] Complete Commissioner approval to Treasury release flow
- [x] Treasury payment reference and processed-state workflow
- [x] AI Governance per-county views
- [x] Education-category-specific AI scoring and simulator integration
- [ ] End-to-end phone-sized application, approval, and disbursement verification — blocked: no open bursary advert exists, so a real new application cannot be submitted

## Selected security fixes
- [x] Restrict staff county/ward lookups to self or administrator
- [x] Remove recipient and unsubscribe-token values from selected email logs
- [x] Reject caller-provided system messages in the public chatbot
- [x] Validate subscription contacts and require a code for lookup/removal
- [x] Replace the unauthenticated website-audit schedule and verify signed-out access denial
- [ ] Close direct anonymous storage writes — signed upload slots are implemented for both forms and unit/API tested; waits for approval to publish the new screens before retiring the old write rule
- [ ] Chatbot paid access restriction — waiting for owner approval to require sign-in for applicant help
