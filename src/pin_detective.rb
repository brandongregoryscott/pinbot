# frozen_string_literal: true

class PinDetective
  BUTTON_ID = /\Apin-detective:(\d{4})\z/

  attr_reader :message, :clue, :deadline

  def initialize(year:, link:, duration:, guess_limit:, current_year: Date.today.year)
    @year = year
    @link = link
    @duration = duration
    @guess_limit = guess_limit
    first_year = [year - 3, current_year - 6].min
    nearby_years = (first_year..[year + 3, current_year].min).to_a
    @choices = ([year] + (nearby_years - [year]).sample(3)).shuffle
    @guesses = {}
  end

  def start(message, clue:, now: monotonic_time)
    @message = message
    @clue = clue
    @deadline = now + @duration
  end

  def guess(message_id:, user_id:, year:, now: monotonic_time)
    return :closed unless @message&.id == message_id && @deadline && now < @deadline
    return :closed if @guesses.size >= @guess_limit
    return :invalid unless @choices.include?(year)
    return :duplicate if @guesses.key?(user_id)

    @guesses[user_id] = year
    @guesses.size == @guess_limit ? :complete : :accepted
  end

  def components
    view = Discordrb::Webhooks::View.new
    view.row do |row|
      @choices.each do |choice|
        row.button(style: :secondary, label: choice.to_s, custom_id: "pin-detective:#{choice}")
      end
    end
    view
  end

  def result
    correct = @guesses.values.count(@year)
    "**Pin Detective** · The answer was **#{@year}**. #{correct} of #{@guesses.size} guessed correctly.\n[View the original pin](#{@link})"
  end

  private

  def monotonic_time
    Process.clock_gettime(Process::CLOCK_MONOTONIC)
  end
end
