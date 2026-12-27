"use strict";

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function validate(schema, value, path) {
  const errors = [];
  const here = path || "$";
  if (!schema) return errors;
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(here + " must equal " + JSON.stringify(schema.const));
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(here + " must be one of " + schema.enum.join(","));
  }
  if (schema.type) {
    const actual = typeOf(value);
    const expected = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!expected.includes(actual) && !(expected.includes("integer") && actual === "number" && Number.isInteger(value))) {
      errors.push(here + " expected " + expected.join("|") + " got " + actual);
      return errors;
    }
  }
  if (schema.type === "integer" && !Number.isInteger(value)) {
    errors.push(here + " must be integer");
  }
  if (schema.type === "string") {
    if (schema.minLength && String(value).length < schema.minLength) errors.push(here + " too short");
    if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) errors.push(here + " invalid date-time");
  }
  if (schema.type === "integer" || schema.type === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(here + " below minimum");
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(here + " above maximum");
  }
  if (schema.type === "object" && value && typeof value === "object") {
    (schema.required || []).forEach((key) => {
      if (value[key] === undefined) errors.push(here + "." + key + " is required");
    });
    if (schema.additionalProperties === false) {
      Object.keys(value).forEach((key) => {
        if (!schema.properties || !schema.properties[key]) errors.push(here + "." + key + " is not allowed");
      });
    }
    Object.keys(schema.properties || {}).forEach((key) => {
      if (value[key] !== undefined) {
        errors.push.apply(errors, validate(schema.properties[key], value[key], here + "." + key));
      }
    });
  }
  return errors;
}

module.exports = { validate };
