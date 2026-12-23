import * as React from 'npm:react@18.3.1'
import {
  Body, Container, Head, Heading, Html, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

const SITE_NAME = 'Bursary-KE'

interface Props {
  code?: string
}

const SubscriptionVerificationCodeEmail = ({ code = '000000' }: Props) => (
  <Html lang="en" dir="ltr">
    <Head />
    <Preview>Your {SITE_NAME} verification code</Preview>
    <Body style={main}>
      <Container style={container}>
        <Heading style={h1}>Confirm it's you</Heading>
        <Text style={text}>
          Use this code to view or remove your bursary alert subscriptions. It expires in 15 minutes.
        </Text>
        <Section style={codeBox}>
          <Text style={codeText}>{code}</Text>
        </Section>
        <Text style={footer}>
          If you did not ask for this code, you can ignore this email and nothing will change. — {SITE_NAME}
        </Text>
      </Container>
    </Body>
  </Html>
)

export const template = {
  component: SubscriptionVerificationCodeEmail,
  subject: 'Your Bursary-KE verification code',
  displayName: 'Alert subscription verification code',
  previewData: { code: '482913' },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Inter, Arial, sans-serif' }
const container = { padding: '24px', maxWidth: '600px' }
const h1 = { fontSize: '22px', fontWeight: 'bold', color: '#006600', margin: '0 0 16px' }
const text = { fontSize: '14px', color: '#333', lineHeight: '1.5', margin: '0 0 16px' }
const codeBox = { backgroundColor: '#f5f7fa', borderRadius: '8px', padding: '16px', margin: '8px 0 16px', textAlign: 'center' as const }
const codeText = { fontSize: '30px', fontWeight: 'bold', letterSpacing: '8px', color: '#111', margin: '0' }
const footer = { fontSize: '12px', color: '#888', margin: '24px 0 0' }
