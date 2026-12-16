import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    validateStep1, validateStep2, fileError, kindFromBytes, normalizeMobile,
    toSubmission, fieldErrorsFrom, utmFrom, newSubmissionKey,
    TENURE_OPTIONS, MAX_FILE_BYTES, DOCUMENT_KINDS, IMAGE_KINDS, STEP1_FIELDS, STEP2_FIELDS, keepFileErrors, hasErrorsIn, EMI_FREQUENCIES,
} from './leadRules.js';

const file = (name, type, size = 1000) => ({ name, type, size });
const pdf = file('aadhaar.pdf', 'application/pdf');
const jpg = file('pan.jpg', 'image/jpeg');
const png = file('shop.png', 'image/png');

const step1 = {
    applicantName: 'Ramesh Kumar', mobile: '98765 43210',
    city: 'Lucknow', pinCode: '226001', loanAmount: '150000', tenureMonths: '6', emiFrequency: 'weekly',
};
const step2 = { shopName: 'Kumar General Store', consent: true };

test('a complete step 1 has no errors; an empty one flags every field in order', () => {
    assert.deepEqual(validateStep1(step1, { aadhaarDoc: pdf, panDoc: jpg }), {});
    const errors = validateStep1({}, {});
    assert.deepEqual(Object.keys(errors).sort(), [...STEP1_FIELDS].sort());
});

test('step 1 asks for the Aadhaar and PAN cards but not their numbers', () => {
    assert.ok(!STEP1_FIELDS.includes('aadhaarNumber') && !STEP1_FIELDS.includes('panNumber'));
    assert.ok(STEP1_FIELDS.includes('aadhaarDoc') && STEP1_FIELDS.includes('panDoc'));
    const errors = validateStep1(step1, {});
    assert.deepEqual(Object.keys(errors).sort(), ['aadhaarDoc', 'panDoc']);
    assert.match(errors.aadhaarDoc, /upload your Aadhaar card/);
    assert.match(errors.panDoc, /upload your PAN card/);
    assert.deepEqual(Object.keys(validateStep1(step1, { aadhaarDoc: pdf })), ['panDoc']);
    assert.deepEqual(Object.keys(validateStep1(step1, { panDoc: jpg })), ['aadhaarDoc']);
});

test('a complete step 2 has no errors; an empty one flags every field', () => {
    assert.deepEqual(validateStep2(step2, { shopImage: png, registrationDoc: pdf }), {});
    assert.deepEqual(Object.keys(validateStep2({}, {})).sort(), [...STEP2_FIELDS].sort());
});

test('mobile and PIN formats', () => {
    assert.equal(normalizeMobile('+91 98765-43210'), '9876543210');
    assert.ok(validateStep1({ ...step1, mobile: '5876543210' }, {}).mobile);
    assert.ok(validateStep1({ ...step1, pinCode: '012345' }, {}).pinCode);
});

test('loan amount rejects zero, negative and decimals', () => {
    for (const [v, bad] of [['0', /more than/], ['-5000', /more than/], ['1500.5', /whole rupees/], ['abc', /number/], ['100000001', /exceed/]]) {
        assert.match(validateStep1({ ...step1, loanAmount: v }, {}).loanAmount, bad, v);
    }
    assert.equal(validateStep1({ ...step1, loanAmount: '1,50,000' }, {}).loanAmount, undefined);
});

test('tenure options are exactly 2 to 12 months', () => {
    assert.deepEqual(TENURE_OPTIONS, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.ok(validateStep1({ ...step1, tenureMonths: '1' }, {}).tenureMonths);
    assert.ok(validateStep1({ ...step1, tenureMonths: '13' }, {}).tenureMonths);
});

test('step 2 asks for the Udyam/GST certificate but not the registration number', () => {
    assert.ok(!STEP2_FIELDS.includes('registrationNumber'));
    assert.ok(STEP2_FIELDS.includes('registrationDoc'));
    const errors = validateStep2(step2, { shopImage: png });
    assert.deepEqual(Object.keys(errors), ['registrationDoc']);
    assert.match(errors.registrationDoc, /upload your Udyam or GST certificate/);
    // A leftover value from an old draft is neither validated nor sent.
    assert.deepEqual(validateStep2({ ...step2, registrationNumber: 'GST123' }, { shopImage: png, registrationDoc: pdf }), {});
    assert.ok(!('registrationNumber' in toSubmission({ ...step1, ...step2, registrationNumber: 'GST123' })));
});

test('file checks: type, size, emptiness and content', () => {
    assert.equal(fileError(pdf, DOCUMENT_KINDS, 'Aadhaar card'), '');
    assert.match(fileError(file('a.gif', 'image/gif'), DOCUMENT_KINDS, 'Aadhaar card'), /JPG, PNG or PDF/);
    assert.match(fileError(pdf, IMAGE_KINDS, 'Shop image'), /JPG or PNG/);
    assert.match(fileError(file('x.exe', 'application/pdf'), DOCUMENT_KINDS, 'PAN card'), /JPG, PNG or PDF/);
    assert.match(fileError(file('big.pdf', 'application/pdf', MAX_FILE_BYTES + 1), DOCUMENT_KINDS, 'PAN card'), /5 MB or smaller/);
    assert.match(fileError(file('e.pdf', 'application/pdf', 0), DOCUMENT_KINDS, 'PAN card'), /empty/);
    assert.match(fileError(pdf, DOCUMENT_KINDS, 'Aadhaar card', new TextEncoder().encode('hello')), /does not look like/);
    assert.equal(fileError(pdf, DOCUMENT_KINDS, 'Aadhaar card', new TextEncoder().encode('%PDF-1.7')), '');
});

test('content sniffing recognises JPEG, PNG and PDF only', () => {
    assert.equal(kindFromBytes([0xff, 0xd8, 0xff, 0xe0]), 'jpeg');
    assert.equal(kindFromBytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'png');
    assert.equal(kindFromBytes(new TextEncoder().encode('%PDF-1.4')), 'pdf');
    assert.equal(kindFromBytes(new TextEncoder().encode('GIF89a')), null);
});

test('submission values are normalised for the API', () => {
    const s = toSubmission({ ...step1, ...step2 });
    assert.equal(s.mobile, '9876543210');
    assert.ok(!('aadhaarNumber' in s) && !('panNumber' in s));
    assert.ok(!('registrationNumber' in s));
    assert.equal(s.consent, 'true');
});

test('server field errors map back to fields and to the step that holds them', () => {
    assert.deepEqual(fieldErrorsFrom([{ field: 'shopImage', message: 'x' }]), { errors: { shopImage: 'x' }, step: 2 });
    assert.equal(fieldErrorsFrom([{ field: 'shopName', message: 'a' }, { field: 'mobile', message: 'b' }]).step, 1);
});

test('UTM parameters are captured from the landing URL', () => {
    assert.deepEqual(utmFrom('?utm_source=fb&utm_campaign=diwali&x=1'), {
        utmSource: 'fb', utmMedium: '', utmCampaign: 'diwali', utmTerm: '', utmContent: '',
    });
});

test('a specific file error survives re-validation while the field is still empty', () => {
    const prev = { aadhaarDoc: 'Aadhaar Card must be a JPG, PNG or PDF file', shopImage: 'Shop Image must be 5 MB or smaller (this file is 6.0 MB)', mobile: 'old' };
    const next = validateStep1({}, {});
    const kept = keepFileErrors(next, prev, {});
    assert.equal(kept.aadhaarDoc, prev.aadhaarDoc);           // specific reason kept
    assert.equal(kept.panDoc, 'Please upload your PAN card'); // nothing chosen yet: generic
    assert.equal(kept.mobile, next.mobile);                   // non-file fields untouched
    const step2 = keepFileErrors(validateStep2({}, {}), prev, {});
    assert.equal(step2.shopImage, prev.shopImage);
    assert.equal(step2.registrationDoc, 'Please upload your Udyam or GST certificate');
});

test('a chosen valid file, or a field with no error, is never given a stale error', () => {
    const prev = { aadhaarDoc: 'Aadhaar Card must be a JPG, PNG or PDF file' };
    const files = { aadhaarDoc: pdf, panDoc: jpg };
    const kept = keepFileErrors(validateStep1(step1, files), prev, files);
    assert.equal(kept.aadhaarDoc, undefined);
    assert.deepEqual(kept, {});
});

test('a step-2 file error survives Back and Continue, without blocking step 1', () => {
    const prev = { shopImage: 'Shop Image must be a JPG or PNG file' };
    const files = { aadhaarDoc: pdf, panDoc: jpg };
    const afterContinue = keepFileErrors(validateStep1(step1, files), prev, files);
    assert.equal(afterContinue.shopImage, prev.shopImage);     // carried to step 2
    assert.equal(hasErrorsIn(afterContinue, STEP1_FIELDS), false); // step 1 may continue
    assert.equal(hasErrorsIn(afterContinue, STEP2_FIELDS), true);
    const replaced = keepFileErrors(validateStep2(step2, { ...files, shopImage: png, registrationDoc: pdf }), afterContinue, { ...files, shopImage: png, registrationDoc: pdf });
    assert.deepEqual(replaced, {});                            // valid replacement clears it
});

test('EMI frequency dropdown options are Daily, Weekly and Bi-Weekly with the API values', () => {
    assert.deepEqual(EMI_FREQUENCIES, [
        { value: 'daily', label: 'Daily' },
        { value: 'weekly', label: 'Weekly' },
        { value: 'bi_weekly', label: 'Bi-Weekly' },
    ]);
});

test('EMI frequency is required, and each option validates and is submitted unchanged', () => {
    assert.equal(validateStep1({ ...step1, emiFrequency: '' }, {}).emiFrequency, 'Please choose how often you would like to pay');
    assert.ok(validateStep1({ ...step1, emiFrequency: 'monthly' }, {}).emiFrequency);
    for (const { value } of EMI_FREQUENCIES) {
        assert.equal(validateStep1({ ...step1, emiFrequency: value }, { aadhaarDoc: pdf, panDoc: jpg }).emiFrequency, undefined, value);
        assert.equal(toSubmission({ ...step1, ...step2, emiFrequency: value }).emiFrequency, value);
    }
});

test('submission keys are v4 UUIDs, unique per call', () => {
    const a = newSubmissionKey();
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(a, newSubmissionKey());
});
